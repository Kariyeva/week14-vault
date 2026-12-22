import {format, withdrawQuote} from './math.js';

export function ownership(shares, total) {
  if (!total || shares == null) return '—';
  const percent = shares * 1000000n / total;
  return shares && !percent ? '< 0.0001%' : format(percent,4) + '%';
}

export function metrics(vault, user) {
  const value = amount => amount == null ? '—' : format(amount);
  const price = shares => !vault?.swapActive && vault?.totalShares && shares != null
    ? format(withdrawQuote(shares,vault.totalTokens,vault.totalShares)) : '—';
  return {
    tokens:value(vault?.balanceA), freeB:value(vault?.balanceB), supply:value(vault?.totalShares),
    price:price(1000000n), balance:value(user?.balance), shares:value(user?.shares),
    fraction:ownership(user?.shares,vault?.totalShares), estimate:price(user?.shares),
    sol:user ? format(BigInt(user.sol),9) : '—',
    mode:vault ? vault.paused ? 'Депозиты на паузе' : 'Без паузы' : '—',
    strategy:vault ? vault.swapActive ? 'Активна' : 'Неактивна' : '—'
  };
}

export function activityFields(row) {
  const names = {initializeVault:'Создание Vault',deposit:'Депозит',withdraw:'Вывод',createUserCard:'Карточка',
    swapTokens:row.toSecond ? 'Swap A → B' : 'Swap B → A', openPosition:'Открытие CLMM',
    closePosition:'Закрытие CLMM', collectFees:'Сбор комиссий'};
  return [
    names[row.operation] ?? 'Операция Vault',
    row.amount == null ? '—' : format(BigInt(row.amount.toString())) +
      (row.operation === 'withdraw' ? ' shares' : ' ток.'),
    row.err ? 'Ошибка' : row.confirmationStatus === 'finalized' ? 'Завершена' : 'Подтверждена',
    row.blockTime == null ? '—' : new Date(row.blockTime*1000).toLocaleString('ru-RU')
  ];
}
