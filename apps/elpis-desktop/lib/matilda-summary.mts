export const summaryKey = "elpis-matilda-summaries-v1";

export function isChatSummary(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 &&
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M}’'\u200c-]*(?: [\p{L}\p{N}][\p{L}\p{N}\p{M}’'\u200c-]*){0,4}$/u.test(value) &&
    !/(?:\bsk-|\b(?:token|password|secret|bearer)\b|[A-Za-z0-9]{24})/iu.test(value);
}
