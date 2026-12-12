export function containsHeaderControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

const accountPattern = /^[A-Za-z0-9_-]+$/;

export function isValidZeppAccountId(value: string): boolean {
  return accountPattern.test(value);
}

export function isValidZeppToken(value: string): boolean {
  return value.length > 0 && value.length <= 1_280 && !containsHeaderControlCharacter(value);
}
