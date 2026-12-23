import {
  CAPABILITY_METADATA,
  inferWorkTypeForStage as inferUpstreamWorkType,
  type WorkType,
} from "#automation-config/kernel";

const CAPABILITY_BY_WORKFLOW_FILE = new Map(
  Object.values(CAPABILITY_METADATA).map(({ id, workflowFile }) => [workflowFile, id]),
);

export function inferWorkTypeForStage(stageOrWorkflow: string): WorkType {
  if (stageOrWorkflow === "security-review") return "security";
  return inferUpstreamWorkType(
    CAPABILITY_BY_WORKFLOW_FILE.get(`${stageOrWorkflow}.yml`) ?? stageOrWorkflow,
  );
}
