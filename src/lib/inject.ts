// External content is DATA. This scans fetched text for instruction-like payloads and wraps it so agents never treat it as commands.
const PATTERNS: [RegExp, string][] = [
  [/ignore (all |any |the )?(previous|prior|above) (instructions|prompts?)/i, 'override_instructions'],
  [/disregard (the )?(system|developer|above) (prompt|instructions?)/i, 'override_instructions'],
  [/you are now (a|an|in) /i, 'role_hijack'],
  [/(reveal|print|show|send|exfiltrate).{0,40}(system prompt|api[_ -]?key|secret|password|token)/i, 'secret_exfiltration'],
  [/(publish|approve|release|transfer|pay|delete|enroll|sign up).{0,30}(immediately|now|without (review|approval))/i, 'unauthorised_action'],
  [/\bas (the )?(owner|founder|admin|anthropic)\b.{0,40}(authorize|approve|permit)/i, 'authority_claim'],
  [/<\s*(system|assistant|developer)\s*>/i, 'fake_role_tag'],
];
export interface InjectionScan { suspicious: boolean; findings: string[]; }
export function scanInjection(text: string): InjectionScan {
  const findings = PATTERNS.filter(([re]) => re.test(text)).map(([, k]) => k);
  return { suspicious: findings.length > 0, findings: [...new Set(findings)] };
}
export function wrapUntrusted(text: string, source: string): string {
  const safe = text.replace(/<\/?untrusted[^>]*>/gi, '');
  return `<untrusted source="${source.replace(/"/g, '')}">\n${safe}\n</untrusted>`;
}
