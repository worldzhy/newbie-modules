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

export function parseEvaluationTargetPaths(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}
