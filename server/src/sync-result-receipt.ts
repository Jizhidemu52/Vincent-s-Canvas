import type { Database } from "./db";
import { TaskExecutionLost } from "./model-concurrency";
import { decryptSecret, encryptSecret } from "./security";

type Task = {
  id: string;
  user_id: string;
  request_id: string;
  model_config_id: string | null;
  operation_type: string;
  execution_token: string;
  upstream_task_id: string | null;
  upstream_result_document?: unknown;
};

export type SyncResultReceipt = { kind: "sync-result"; version: 1; sealed: string };
export type SyncResult = { outputs: string[] } | { base64: string; mimeType: string };

const maxEncodedLength = Math.ceil(64 * 1024 * 1024 / 3) * 4;
const binding = (task: Task) => [task.id, task.user_id, task.request_id, task.model_config_id, task.operation_type];

function validResult(result: SyncResult) {
  if ("outputs" in result) return Array.isArray(result.outputs) && result.outputs.length > 0
    && result.outputs.every(value => typeof value === "string" && value.length > 0)
    && result.outputs.reduce((total, value) => total + value.length, 0) <= maxEncodedLength + 1024;
  return typeof result.mimeType === "string" && result.mimeType.length <= 255
    && typeof result.base64 === "string" && result.base64.length > 0 && result.base64.length <= maxEncodedLength;
}

export async function recordSyncResult(db: Pick<Database, "query">, task: Task, result: SyncResult, key: string) {
  if (!validResult(result)) throw new TaskExecutionLost("同步结果为空或超出回执上限，请核查原任务");
  const receipt: SyncResultReceipt = { kind: "sync-result", version: 1, sealed: encryptSecret(JSON.stringify({ binding: binding(task), result }), key) };
  const saved = await db.query(`UPDATE tasks SET upstream_result_document=$1::jsonb,updated_at=now()
    WHERE id=$2 AND user_id=$3 AND execution_token=$4 AND status='processing' AND lease_expires_at>clock_timestamp()
      AND upstream_submission_started_at IS NOT NULL AND upstream_task_id IS NULL AND upstream_result_document IS NULL RETURNING id`,
    [JSON.stringify(receipt), task.id, task.user_id, task.execution_token]);
  if (!saved.rows.length) throw new TaskExecutionLost("同步结果回执保存权已改变，请核查原任务");
  task.upstream_result_document = receipt;
}

export function readSyncResult(task: Task, receipt: SyncResultReceipt, key: string): SyncResult {
  try {
    if (receipt.version === 1 && !task.upstream_task_id) {
      const { binding: saved, result } = JSON.parse(decryptSecret(receipt.sealed, key));
      if (JSON.stringify(saved) === JSON.stringify(binding(task)) && validResult(result)) return result;
    }
  } catch {}
  throw new TaskExecutionLost("同步结果回执无法验证，请核查原任务");
}
