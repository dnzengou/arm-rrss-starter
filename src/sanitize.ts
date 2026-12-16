/**
 * Canonical Input Sanitization & Tag Stripping (Blueprint §Gate 1 Rb·2).
 *
 * Wraps external content in <untrusted_external_content>…</untrusted_external_content>
 * and neutralises embedded role markers that could re-open a system-prompt channel.
 */

// Zero-width and bidi characters are a known Indirect Prompt Injection vector
// (OWASP LLM01). We strip them whole, not just escape, because nothing legitimate
// needs them inside tool-call arguments or ingested external text.
const INVISIBLE = /[​-‏‪-‮⁠-⁯﻿]/g;

const ROLE_HEADERS = /(?<=^|\n)\s*(system|human|assistant|tool|user)\s*:/gi;

export type SanitizedContent = {
  text: string;
  stripped: { invisibleChars: number; roleHeaders: number };
};

export function sanitizeExternalContent(raw: string): SanitizedContent {
  let invisibleChars = 0;
  const noInvisible = raw.replace(INVISIBLE, () => {
    invisibleChars += 1;
    return "";
  });

  let roleHeaders = 0;
  const noRoles = noInvisible.replace(ROLE_HEADERS, (match) => {
    roleHeaders += 1;
    // Escape the delimiter rather than drop it, so human text that happens to
    // contain the word "User:" stays readable.
    return match.replace(":", "∶"); // ratio colon
  });

  return {
    text: `<untrusted_external_content>${noRoles}</untrusted_external_content>`,
    stripped: { invisibleChars, roleHeaders },
  };
}
