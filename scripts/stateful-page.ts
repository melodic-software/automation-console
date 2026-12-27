export function installDemoFixtures() {
  const originalFetch = window.fetch;
  const session = { id: "demo", state: "running", title: "Demo terminal", parked: false };
  const fixtures = new Map<string, unknown>([
    ["/api/sessions", { sessions: [session] }],
    ["/api/harnesses", { harnesses: [] }],
    ["/api/plugin-profiles", { profiles: [] }],
    ["/api/terminal-profile", {}],
  ]);
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (url.origin === location.origin && method === "GET") {
      if (fixtures.has(url.pathname)) return Response.json(fixtures.get(url.pathname));
      if (url.pathname === "/api/entity/pr") {
        return Response.json({
          entity: {
            kind: "pull_request",
            repository: url.searchParams.get("repo"),
            number: Number(url.searchParams.get("number")),
            state: "OPEN",
            body: "Review this change to the console before merging the pull request.",
            checks: [{ name: "Demo check", status: "COMPLETED", conclusion: "SUCCESS" }],
            diffFiles: [
              {
                filename: "src/dashboard/a-long-file-name-that-must-wrap-in-the-inspector.ts",
                additions: 123,
                deletions: 45,
                patch: `+${"example ".repeat(30)}`,
              },
            ],
          },
        });
      }
    }
    return originalFetch(input, init);
  };
  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args) {
      const url = new URL(args[0]);
      if (url.host !== location.host || url.pathname !== "/ws/terminal/demo") {
        return Reflect.construct(target, args);
      }
      const socket = {
        readyState: Number(WebSocket.OPEN),
        send() {},
        close() {
          socket.readyState = WebSocket.CLOSED;
        },
      };
      return socket;
    },
  });
}

export async function verifyReviewTabs() {
  const sheet = document.querySelector<HTMLElement>("#item-inspector-sheet");
  const tabs = [...document.querySelectorAll<HTMLElement>('#entity-live-root [role="tab"]')];

  const problems: string[] = [];
  if (sheet?.offsetWidth !== 420) problems.push(`drawer width=${sheet?.offsetWidth}`);
  function checkWidth(panel: HTMLElement, label: string | null) {
    const body = sheet?.querySelector<HTMLElement>(".inspector-sheet-body");
    if (!body?.clientWidth || body.scrollWidth > body.clientWidth) {
      problems.push(`${label} clips inspector body`);
    }
    if (panel.scrollWidth > panel.clientWidth) {
      problems.push(`${label} overflow=${panel.scrollWidth - panel.clientWidth}`);
    }
  }
  function checkCounter(panel: HTMLElement) {
    const counter = panel.querySelector(".diff-file summary .tnum");
    if (
      counter?.textContent !== "+123 / -45" ||
      !counter.clientWidth ||
      counter.scrollWidth > counter.clientWidth ||
      counter.getBoundingClientRect().right > panel.getBoundingClientRect().right
    ) {
      problems.push("missing or clipped diff counter");
    }
  }
  const labels = ["Evidence", "Diff (1)", "Brief & log"];
  if (tabs.length !== labels.length) problems.push(`tab count=${tabs.length}`);
  for (const [index, tab] of tabs.entries()) {
    tab.click();
    const panel = document.getElementById(tab.getAttribute("aria-controls") ?? "");
    if (
      tab.textContent !== labels[index] ||
      tab.getAttribute("aria-selected") !== "true" ||
      panel?.getAttribute("role") !== "tabpanel" ||
      panel.getAttribute("aria-labelledby") !== tab.id ||
      !panel.clientWidth ||
      panel.closest("[hidden]")
    ) {
      problems.push(`check selection and panel for ${labels[index]}`);
      continue;
    }
    const diff = panel.querySelector("details");
    if (diff) diff.open = true;
    await new Promise(requestAnimationFrame);
    checkWidth(panel, tab.textContent);
    if (index === 1) checkCounter(panel);
  }
  return problems;
}

export async function checkTerminalNavigation() {
  const pane = document.querySelector(".ac-term-stage .ac-term-pane");
  const terminal = pane?.querySelector(".xterm");
  if (!pane || !terminal) return "terminal did not mount";
  function navigate(target: string) {
    const link = document.querySelector<HTMLElement>(`#topics a[data-hub="${target}"]`);
    if (!link) return false;
    return new Promise<boolean>((resolve) => {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
        resolve(false);
      }, 5000);
      window.addEventListener(
        "ac:fragment-swapped",
        () => {
          clearTimeout(timer);
          resolve(link.getAttribute("aria-current") === "page");
        },
        { once: true, signal: controller.signal },
      );
      link.click();
    });
  }
  for (const hub of ["needs-you", "runs", "system"]) {
    for (const target of [hub, "sessions"]) {
      const swapped = await navigate(target);
      if (!swapped) return `navigation failed at ${target}`;
      if (target !== "sessions" && !pane.closest(".ac-term-parking")?.isConnected) {
        return `terminal lost on ${target}`;
      }
    }
    if (
      !(await waitForSelector(".ac-term-stage .ac-term-pane .xterm")) ||
      document.querySelector(".ac-term-stage .ac-term-pane .xterm") !== terminal
    ) {
      return `terminal replaced after ${hub}`;
    }
  }
  return "";
}

export function waitForSelector(selector: string) {
  return new Promise<boolean>((resolve) => {
    if (document.querySelector(selector)) return resolve(true);
    const observer = new MutationObserver(() => {
      if (document.querySelector(selector)) finish(true);
    });
    const timer = window.setTimeout(() => finish(false), 5000);
    function finish(found: boolean) {
      observer.disconnect();
      window.clearTimeout(timer);
      resolve(found);
    }
    observer.observe(document, { subtree: true, childList: true, attributes: true });
  });
}
