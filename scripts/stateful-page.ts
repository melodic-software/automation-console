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
        onmessage: null as ((event: MessageEvent) => void) | null,
        send() {},
        close() {
          socket.readyState = WebSocket.CLOSED;
        },
      };
      queueMicrotask(() => {
        const data = JSON.stringify({ type: "output", data: "\x1b[38;2;255;0;0mred\x1b[0m" });
        socket.onmessage?.(new MessageEvent("message", { data }));
      });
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
  const NAVIGATION_TIMEOUT_MS = 5000;
  const pane = document.querySelector(".ac-term-stage .ac-term-pane");
  const terminal = pane?.querySelector(".xterm");
  if (!pane || !terminal) return "terminal did not mount";
  await waitForSelector(".ac-term-stage .xterm-rows span[style*=color]");
  const red = [...terminal.querySelectorAll(".xterm-rows span")]
    .filter((span) => getComputedStyle(span).color === "rgb(255, 0, 0)")
    .map((span) => span.textContent)
    .join("");
  if (!red.includes("red")) return "DOM renderer lost truecolor terminal output";
  function navigate(target: string) {
    const link = document.querySelector<HTMLElement>(`#topics a[data-hub="${target}"]`);
    if (!link) return false;
    return new Promise<boolean>((resolve) => {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
        resolve(false);
      }, NAVIGATION_TIMEOUT_MS);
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
    if (!(await navigate(hub))) return `navigation failed at ${hub}`;
    if (!pane.closest(".ac-term-parking")?.isConnected) return `terminal lost on ${hub}`;
    if (!(await navigate("sessions"))) return `could not return from ${hub}`;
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
