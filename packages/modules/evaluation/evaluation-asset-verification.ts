export interface AssetVerificationRow {
  lastVerifiedAt: Date | null;
  verificationStatus: string;
}

/** Successful probes preserve the original verification time and reset failures. */
export function buildAssetVerificationSuccessUpdate<VerificationMethod extends string>(input: {
  method: VerificationMethod;
  now: Date;
  previousVerifiedAt: Date | null;
}): {
  verificationStatus: "VERIFIED";
  verificationMethod: VerificationMethod;
  verifiedAt: Date;
  lastVerifiedAt: Date;
  verificationFailureCount: 0;
} {
  return {
    verificationStatus: "VERIFIED",
    verificationMethod: input.method,
    verifiedAt: input.previousVerifiedAt ?? input.now,
    lastVerifiedAt: input.now,
    verificationFailureCount: 0,
  };
}

/** Failed probes keep the current status until the configured threshold is reached. */
export function buildAssetVerificationFailureUpdate(input: {
  previousFailureCount: number;
  currentStatus: string;
  failureThreshold: number;
}): { verificationFailureCount: number; verificationStatus: string } {
  const verificationFailureCount = input.previousFailureCount + 1;
  return {
    verificationFailureCount,
    verificationStatus: verificationFailureCount >= input.failureThreshold ? "FAILED" : input.currentStatus,
  };
}

/** Lazy re-verification keeps the last known status when the host probe errors. */
export async function resolveAssetVerificationStatusForSubmission(
  row: AssetVerificationRow,
  intervalMs: number,
  check: () => Promise<{ status: string }>,
  now = new Date(),
): Promise<string> {
  const due = !row.lastVerifiedAt || now.getTime() - row.lastVerifiedAt.getTime() >= intervalMs;
  if (!due) return row.verificationStatus;
  try {
    return (await check()).status;
  } catch {
    return row.verificationStatus;
  }
}

export function parseEvaluationTargetPaths(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}
