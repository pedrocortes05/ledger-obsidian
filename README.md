# Ledger for Obsidian (fork)

Personal finance tracking from the comfort of Obsidian. All of your data is
stored in a plain text [Ledger](https://www.ledger-cli.org) file in your vault
and stays compatible with `ledger` and other plain text accounting tools.

This is a fork of [tgrosinger/ledger-obsidian](https://github.com/tgrosinger/ledger-obsidian).

## Features

- **Quick entry** with the `Add to Ledger` command, ribbon icon or an
  `obsidian://ledger` link (works on mobile).
  - Payees and accounts are suggested by how recently you used them.
  - Picking a known payee fills in the accounts, amounts, currency and budget
    lines of its last transaction.
  - Any commodity: `$`, `USD`, `EUR`, shares, crypto or quoted commodities like
    `"Gel Beta Fuel"`. The list comes from your ledger file and new amounts are
    written in the same style.
  - Leave one amount empty to balance the transaction automatically.
  - Budget lines are written as virtual postings, e.g.
    `2024/11/29 (Budget:Boston) Star Market` with `(Budget:Boston)  -34.73 USD`.
  - New transactions are inserted in date order.
- **Dashboard** (desktop and mobile) for any `.ledger` file:
  - Net worth and account charts per commodity (commodities are never added
    together or converted).
  - Date presets: this month, last 3 months, year to date, last 12 months, all
    time, or a custom range.
  - **Budgets** tab summarizing every virtual account.
  - **Unreviewed** tab listing transactions tagged `:unreviewed:` with a
    _Mark reviewed_ action.
  - Edit, copy and delete transactions. Edits keep everything the form does not
    show (prices, lots, assertions, metadata comments) exactly as written.

### Supported Ledger syntax

Accounts with spaces, digits, hyphens and accents; `$10`, `-$10`, `$-10`,
`10 USD`, quoted commodities; `@` and `@@` prices, `{lot}` costs and `[lot dates]`;
balance assertions and assignments (`= $500`); `(virtual)` and `[balanced virtual]`
postings; header status, codes, aux dates and notes; `alias`, `account`,
`commodity`, `payee` and `P` directives. Periodic (`~`) and automated (`=`)
transactions and `comment` blocks are skipped. `include` is not supported.

Missing amounts are inferred like ledger-cli, per commodity, and balance
assertions are verified. Problems are listed at the top of the dashboard.

## Commands

- `Add to Ledger` – open the transaction form.
- `Open Ledger dashboard` – open the dashboard for the ledger file configured in
  the settings. Clicking any `.ledger` file also opens its dashboard.
- `Reset Ledger Tutorial progress` – show the dashboard tutorial again.

## Quick entry links

Create a shortcut (e.g. on your phone home screen) to a link like:

```
obsidian://ledger?payee=Uber&amount=149.92&currency=$&account=Expenses:Transport&from=Assets:Checking
```

| Parameter  | Meaning                                                                 |
| ---------- | ----------------------------------------------------------------------- |
| `type`     | `expense`, `income` or `transfer`                                       |
| `payee`    | Payee. Without `account`/`from`, the last transaction for it is copied. |
| `amount`   | Total amount, e.g. `149.92`                                             |
| `currency` | Commodity, e.g. `$` or `USD`                                            |
| `account`  | Expense account (expense), deposit account (income) or "to" (transfer)  |
| `from`     | Paying account (expense), income account (income) or "from" (transfer)  |
| `date`     | `YYYY-MM-DD`                                                            |
| `comment`  | Memo for the first line                                                 |

All parameters are optional and invalid values are ignored. The form always
opens so you can review before saving.

## Finance dashboard

A ```` ```ledger-dashboard ```` code block in any note renders a card
dashboard covering:

- net worth and runway
- alerts
- the period's income, spending and savings rate
- budgets, with a pace tick
- categories against their 3-month average
- cash flow and net worth history
- investments at market value against cost
- accounts and loans
- transactions to review

Click a transaction to edit it; **Reviewed** removes its `:unreviewed:` tag.
An optional `period: month | last-month | 3m | ytd | 12m | all` sets the
starting period. **Cards** picks which cards show, or a preset.

On desktop the numbers come from ledger-cli
(`ledger -f <file> --price-db <prices> -X $`), so they match `ledger bal`
and `Scripts/ledger/dashboard.py`. On mobile they are estimated from `$`
amounts only, and the dashboard says so. The ledger binary, the price
database and the investment accounts are set in the plugin settings.

A ```` ```ledger-alerts ```` block (by default in `Atlas/Finance/Alerts.md`)
configures the **Alerts** card: built-in checks (budget, runway,
unreviewed, unknown, burn, large, loans, savings, parse-errors) and your own
rules (`when: payee ~ oxxo`, `say: "{count} OXXO runs"`). The block also
renders which rules are firing.

### Terminal

`finance` is the same dashboard in a terminal, btop-style. It redraws on
resize, uses two columns when the terminal is wide, and reloads when the
ledger file changes.

```
finance [--once] [--period ytd] [--preset all|overview|spending|wealth|review] [--account ACCOUNT] [--vault PATH]
```

| Keys | Action |
| --- | --- |
| ↑↓ | Select a transaction |
| ↵ | Details (edit, copy as new, delete) |
| `a` | Add a transaction (autofills from the payee) |
| `e` | Edit the selected transaction: postings, splits, budget lines, tags and metadata |
| `E` | Edit it as text in `$VISUAL` / `$EDITOR` |
| `f` | Show one account's register: what hit it, a running balance and the period total. Or a tag, written like ledger: `%trip` or `%trip=Boston` shows the tagged transactions and what was received (the transactions' Income postings), spent (the tagged Expenses postings) and the net, per currency; a tagged transfer shows greyed and isn't counted |
| `b` | Show one budget's transactions in the period, spent so far against its limit (the budget in force each month, summed), marking where it went over |
| `e` (in the `b` picker) | Edit or add budgets from a date: change amounts, add an Expenses account, remove one. The same start date replaces that set; a new date adds a set, and earlier months keep theirs |
| Space / `*` | In a register, mark a row / all rows; the title shows the marked total |
| `M` | Move the marked postings (or the selected one) to another account, after a preview |
| Esc | Clear marks, then the account filter |
| `v` | Mark the selected transaction reviewed |
| ←→ | Change period |
| `1`–`0` | Toggle cards |
| `p` / `m` | Presets / cards menu |
| `r` | Refresh |
| `q` | Quit |

Build it with `npm run build:cli`, which writes `bin/finance.cjs`.

## Events

Tag transactions with the note of the event they belong to — a TaskNotes note
tagged `event` — and the plugin connects the two:

```
2026/05/16 Bistro
    ; event: [[2026-05-14 Porto trip]]
    Expenses:Food:Restaurants    $640.00
    Liabilities:CreditCard
```

An event's dates are its `scheduled` day through `due`, or `scheduled` plus
`timeEstimate` (minutes) when that's a day or more.

- ````ledger-event```` in an event note shows what its transactions received
  (their Income postings) and spent (the tagged Expenses postings), and the
  list. `event: "[[Another note]]"` shows another one. In a note that isn't an
  event and has no transactions it shows nothing, so it can go in the TaskNotes
  body template.
- ````ledger-events```` lists every event with its cost, newest first, with
  totals by the notes' tags (#trip, #race). Options: `year: 2026`, `tag: trip`.
- Alerts (dashboard, Alerts note and terminal): transactions tagged with a note
  that doesn't exist (renaming a note doesn't update the ledger), and spending
  during a multi-day event in the last 60 days with no event tag.
  `; event: none` marks a transaction as not part of the event.
- In the terminal app, `f` → `!%event` lists exactly that spending, with its event. Mark rows
  (`space`, `*`) and `T` tags them with an event (that day's first) or `none`, after a
  preview; tagged ones drop off the list. `T` works in any register.
- In the terminal app's form, `ctrl-e` tags the event on the transaction's date
  (trips first; again for the next one), and completing `event:` lists that
  day's events first. `%event=[[Note]]` in `f` filters by one.

## Development

```sh
yarn install
yarn dev        # rebuild main.js on change
yarn build      # type check and production build
yarn test
yarn lint
```

`yarn check-ledger path/to/file.ledger` parses a ledger file with the plugin and
compares every account balance, per commodity, with `ledger register`. It
requires the `ledger` executable and never modifies the file.

To try a build, copy `main.js`, `manifest.json` and `styles.css` into
`<vault>/.obsidian/plugins/ledger-obsidian-pedro/`.

## More info

- <https://www.ledger-cli.org>
- <https://plaintextaccounting.org>

If this plugin is useful to you, consider supporting the original author:

[![GitHub Sponsors](https://img.shields.io/github/sponsors/tgrosinger?style=social)](https://github.com/sponsors/tgrosinger)
[![Paypal](https://img.shields.io/badge/paypal-tgrosinger-yellow?style=social&logo=paypal)](https://paypal.me/tgrosinger)
