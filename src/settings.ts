const defaultSettings: ISettings = {
  tutorialIndex: 0,

  currencySymbol: '$',
  ledgerFile: 'transactions.ledger',

  assetAccountsPrefix: 'Assets',
  expenseAccountsPrefix: 'Expenses',
  incomeAccountsPrefix: 'Income',
  liabilityAccountsPrefix: 'Liabilities',

  groupAccount: '',
  groupKey: '',

  ledgerBinary: 'ledger',
  priceDb: 'Scripts/ledger/prices.txt',
  alertsPath: 'Atlas/Finance/Alerts.md',
  investmentAccounts: 'Brokerage=Assets:Banking:Brokerage, Crypto=Assets:Banking:Crypto',
  dashboardCards: [
    'hero', 'alerts', 'flow', 'budgets', 'goals', 'categories', 'cashflow',
    'networth', 'investments', 'accounts', 'loans', 'recent',
  ],
};

export interface ISettings {
  tutorialIndex: number;

  /** Default commodity for new transactions, e.g. "$" or "USD". */
  currencySymbol: string;
  ledgerFile: string;

  assetAccountsPrefix: string;
  expenseAccountsPrefix: string;
  incomeAccountsPrefix: string;
  liabilityAccountsPrefix: string;

  /** Account shown in the dashboard's "By tag" view. */
  groupAccount: string;
  /** Metadata key the "By tag" view groups by, e.g. "Edition". */
  groupKey: string;

  /** ledger-cli executable for the finance dashboard (desktop only). */
  ledgerBinary: string;
  /** Vault path of the ledger price database, passed as --price-db. */
  priceDb: string;
  /** Note holding the ```ledger-alerts``` block. */
  alertsPath: string;
  /** Accounts valued as investments: `Name=Account, Name=Account`. */
  investmentAccounts: string;
  /** Cards shown on the finance dashboard (ids from finance/cards.ts). */
  dashboardCards: string[];
}

/**
 * settingsWithDefaults fills in missing settings and drops settings that no
 * longer exist (virtual accounts are now detected from their parentheses).
 */
export const settingsWithDefaults = (
  settings: Partial<ISettings> | null | undefined,
): ISettings => {
  const result = { ...defaultSettings };
  if (settings) {
    (Object.keys(defaultSettings) as (keyof ISettings)[]).forEach((key) => {
      const value = settings[key];
      if (value !== undefined && typeof value === typeof defaultSettings[key]) {
        (result as Record<string, unknown>)[key] = value;
      }
    });
  }
  return result;
};
