type Input = Event & { currentTarget: HTMLInputElement };

/** Uses what was typed, or shows the old number again if it is not valid. */
export function number(e: Input, old: number, use: (v: number) => void) {
  const v = e.currentTarget.valueAsNumber;
  if (Number.isNaN(v) || !e.currentTarget.validity.valid) e.currentTarget.value = String(old);
  else use(v);
}

/** Like number(), for fields that may be left empty. */
export function optionalNumber(e: Input, old: number | null, use: (v: number | null) => void) {
  const { valueAsNumber: v, validity } = e.currentTarget;
  if (!validity.valid) e.currentTarget.value = old === null ? '' : String(old);
  else use(Number.isNaN(v) ? null : v);
}

/** As modifiers are written. */
export const signed = (n: number) => (n < 0 ? String(n) : `+${n}`);

export const RULES_HINT = 'Darkvision distances are not converted. Check them on your tokens.';
