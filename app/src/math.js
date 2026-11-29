export function parseAmount(text, decimals = 6) {
  const value = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(value)) throw Error('Введите положительное число.');
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > decimals) throw Error('Слишком много знаков после запятой.');
  const amount = BigInt(whole + fraction.padEnd(decimals, '0'));
  if (amount === 0n || amount > 2n ** 64n - 1n) throw Error('Сумма вне допустимого диапазона.');
  return amount;
}
export function format(amount, decimals = 6) {
  if (decimals === 0) return String(amount);
  const value = String(amount).padStart(decimals + 1, '0');
  return (value.slice(0, -decimals) + '.' + value.slice(-decimals)).replace(/\.?0+$/, '');
}
export function depositQuote(amount, tokens, shares) {
  const fee = amount / 100n;
  const net = amount - fee;
  return {fee, shares: tokens && shares ? net * shares / tokens : net};
}
export function withdrawQuote(amount, tokens, shares) {
  return shares ? amount * tokens / shares : 0n;
}
export function checkedQuote(kind, amount, vault, user) {
  if (!user?.card) throw Error('Сначала создайте карточку.');
  if (vault.swapActive) throw Error('Депозит и вывод отключены: vault использует рыночную стратегию.');
  if (kind === 'deposit') {
    if (vault.paused) throw Error('Депозиты на паузе.');
    if (amount < vault.minDeposit) throw Error('Минимальный депозит: ' + format(vault.minDeposit, vault.decimals));
    if (amount > user.balance) throw Error('Недостаточно токенов на кошельке.');
    const quote = depositQuote(amount, vault.totalTokens, vault.totalShares);
    if (!quote.shares || quote.shares > 2n ** 64n - 1n) throw Error('Недопустимое количество shares.');
    return quote;
  }
  if (amount > user.shares || amount > user.card.shares || amount > vault.totalShares) throw Error('Недостаточно shares.');
  const tokens = withdrawQuote(amount, vault.totalTokens, vault.totalShares);
  if (!tokens) throw Error('Вывод слишком мал.');
  return {tokens};
}
