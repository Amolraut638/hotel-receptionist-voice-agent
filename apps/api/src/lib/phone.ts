const INDIAN_MOBILE_RE = /^[6-9]\d{9}$/;
const TEXT_PHONE_RE = /(?<!\d)(?:\+?91[\s-]*)?(?:0)?[6-9](?:[\s-]?\d){9}(?!\d)/g;

export function normalizeIndianPhone(input: string): string | null {
  const stripped = input.trim().replace(/[\s()-]/g, '');
  let digits = stripped;

  if (digits.startsWith('+91')) {
    digits = digits.slice(3);
  } else if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }

  return INDIAN_MOBILE_RE.test(digits) ? digits : null;
}

export function maskPhone(phone: string): string {
  const normalized = normalizeIndianPhone(phone) ?? phone.trim();
  if (normalized.length <= 4) {
    return '****';
  }
  return `${'*'.repeat(normalized.length - 4)}${normalized.slice(-4)}`;
}

export function maskPhonesInText(text: string): string {
  return text.replace(TEXT_PHONE_RE, (match) => maskPhone(match));
}
