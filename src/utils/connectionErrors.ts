import type { TranslationDict } from "../i18n/translations";

/** Broad causes of a failed RDP / SSH / SFTP connection, matched from the backend message. */
export type ConnectionErrorKind =
  | "timeout"
  | "unreachable"
  | "dns"
  | "nla"
  | "auth"
  | "sshKey"
  | "negotiation"
  | "promptMissing"
  | "unknown";

// Order matters: more specific patterns first. Backend messages mix zh-TW context with
// English library errors, so both languages are matched.
const PATTERNS: [ConnectionErrorKind, RegExp][] = [
  ["promptMissing", /連線時輸入/],
  ["sshKey", /私鑰|private key|passphrase/i],
  ["nla", /NLA|CredSSP/i],
  ["auth", /認證失敗|authenticat|password|logon failure|login failed|access denied|permission denied/i],
  ["timeout", /逾時|timed? ?out|timeout/i],
  ["dns", /resolve|no such host|getaddrinfo|name or service not known|不明的主機/i],
  ["unreachable", /無法連接|拒絕|refused|unreachable|no route|10061|10060|reset by peer/i],
  ["negotiation", /negotiation|協商|handshake|交握/i],
];

export function classifyConnectionError(message: string): ConnectionErrorKind {
  return PATTERNS.find(([, re]) => re.test(message))?.[0] ?? "unknown";
}

/** Plain-language headline and next step for a failure; `null` when no specific cause is known. */
export function describeConnectionError(
  t: TranslationDict,
  message: string
): { title: string; hint: string } | null {
  switch (classifyConnectionError(message)) {
    case "timeout":
      return { title: t.errTimeoutTitle, hint: t.errTimeoutHint };
    case "unreachable":
      return { title: t.errUnreachableTitle, hint: t.errUnreachableHint };
    case "dns":
      return { title: t.errDnsTitle, hint: t.errDnsHint };
    case "nla":
      return { title: t.errNlaTitle, hint: t.errNlaHint };
    case "auth":
      return { title: t.errAuthTitle, hint: t.errAuthHint };
    case "sshKey":
      return { title: t.errSshKeyTitle, hint: t.errSshKeyHint };
    case "negotiation":
      return { title: t.errNegotiationTitle, hint: t.errNegotiationHint };
    case "promptMissing":
      return { title: t.errPromptMissingTitle, hint: t.errPromptMissingHint };
    default:
      return null;
  }
}
