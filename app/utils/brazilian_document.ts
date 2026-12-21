/**
 * Validação matemática (módulo 11) de CPF e CNPJ brasileiros.
 * Rejeita sequências repetidas (`00000000000`, `11111111111111`) e erros de
 * digitação nos dígitos verificadores.
 */
export function isValidCpf(digits: string): boolean {
  if (!/^\d{11}$/.test(digits)) return false
  if (/^(\d)\1{10}$/.test(digits)) return false

  let sum = 0
  for (let i = 0; i < 9; i++) {
    sum += Number(digits[i]) * (10 - i)
  }
  const firstCheck = ((sum * 10) % 11) % 10
  if (firstCheck !== Number(digits[9])) return false

  sum = 0
  for (let i = 0; i < 10; i++) {
    sum += Number(digits[i]) * (11 - i)
  }
  const secondCheck = ((sum * 10) % 11) % 10
  return secondCheck === Number(digits[10])
}

export function isValidCnpj(digits: string): boolean {
  if (!/^\d{14}$/.test(digits)) return false
  if (/^(\d)\1{13}$/.test(digits)) return false

  const calcDigit = (slice: string, weights: readonly number[]) => {
    const sum = weights.reduce((acc, weight, idx) => acc + Number(slice[idx]) * weight, 0)
    const remainder = sum % 11
    return remainder < 2 ? 0 : 11 - remainder
  }

  const firstCheck = calcDigit(digits.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  if (firstCheck !== Number(digits[12])) return false

  const secondCheck = calcDigit(digits.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return secondCheck === Number(digits[13])
}

export function isValidCpfOrCnpj(digits: string): boolean {
  return digits.length === 11 ? isValidCpf(digits) : isValidCnpj(digits)
}
