// Development-only seed with synthetic data. Run with: node scripts/seed-dev.ts
import { config as loadEnv } from 'dotenv'
import postgres from 'postgres'
// @ts-ignore Node requires the .ts extension here; tsconfig does not enable allowImportingTsExtensions.
import { createAdvisoryDevDbGate, DB_TAG_QUERY, extractDbTag, resolveDatabaseEnvironment } from '../lib/env-guard.ts'
// @ts-ignore Node requires the .ts extension here; tsconfig does not enable allowImportingTsExtensions.
import { assertDevelopmentEnvIsolated } from './dev-env-isolation.ts'

assertDevelopmentEnvIsolated(process.env)
loadEnv({ path: '.env.local', quiet: true })

const HISTORY_YEARS = 5
const BATCH_SIZE = 400
const UBER_NET_RATIO = 0.77
const DOORDASH_NET_RATIO = 0.85

const STORES = [
  { key: 'st-clair', name: 'St. Clair', code: 'KB-STC', base: 1.0 },
  { key: 'woodbridge', name: 'Woodbridge', code: 'KB-WDB', base: 0.85 },
]

type SaleRow = Record<string, string | number>

// Deterministic PRNG so repeated runs generate identical rows.
function createRandom(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const round2 = (value: number) => Number(value.toFixed(2))
const toDateKey = (date: Date) => date.toISOString().slice(0, 10)

function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number) {
  const first = new Date(Date.UTC(year, month, 1))
  const offset = (weekday - first.getUTCDay() + 7) % 7
  return new Date(Date.UTC(year, month, 1 + offset + (nth - 1) * 7))
}

const HOLIDAYS: Array<{ name: string; category: string; description: string; dateFor: (year: number) => Date }> = [
  { name: "New Year's Day", category: 'public', description: 'Synthetic holiday entry', dateFor: (y) => new Date(Date.UTC(y, 0, 1)) },
  { name: "Valentine's Day", category: 'seasonal', description: 'Synthetic holiday entry', dateFor: (y) => new Date(Date.UTC(y, 1, 14)) },
  { name: "Mother's Day", category: 'seasonal', description: 'Synthetic holiday entry', dateFor: (y) => nthWeekdayOfMonth(y, 4, 0, 2) },
  { name: 'Canada Day', category: 'public', description: 'Synthetic holiday entry', dateFor: (y) => new Date(Date.UTC(y, 6, 1)) },
  { name: 'Thanksgiving', category: 'public', description: 'Synthetic holiday entry', dateFor: (y) => nthWeekdayOfMonth(y, 9, 1, 2) },
  { name: 'Christmas Day', category: 'public', description: 'Synthetic holiday entry', dateFor: (y) => new Date(Date.UTC(y, 11, 25)) },
]

function buildSaleRow(storeId: string, base: number, date: Date, random: () => number): SaleRow {
  const day = date.getUTCDay()
  const weekendBoost = day === 5 || day === 6 ? 1.35 : day === 0 ? 1.15 : 1
  const level = base * weekendBoost * (0.85 + random() * 0.3)

  const cardSales = round2(2600 * level)
  const cashSales = round2(900 * level)
  const uberEatsSales = round2(520 * level * (0.7 + random() * 0.6))
  const doorDashSales = round2(430 * level * (0.7 + random() * 0.6))
  const cashAndCarrySales = round2(260 * level * (0.6 + random() * 0.8))
  const tips = round2(cardSales * (0.04 + random() * 0.03))

  const totalSales = round2(cardSales + cashSales + uberEatsSales + doorDashSales + cashAndCarrySales)
  const expectedCash = round2(cashSales - tips)
  const actualCash = round2(expectedCash + (random() - 0.5) * 20)
  const netSales = round2(
    cardSales + cashSales + cashAndCarrySales + uberEatsSales * UBER_NET_RATIO + doorDashSales * DOORDASH_NET_RATIO,
  )
  const ubereatsCommission = round2(uberEatsSales * (1 - UBER_NET_RATIO))
  const doordashCommission = round2(doorDashSales * (1 - DOORDASH_NET_RATIO))

  return {
    store_id: storeId,
    sale_date: toDateKey(date),
    day_of_week: date.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }),
    gross_sale: totalSales,
    card_without_tips: cardSales,
    paid_out: tips,
    card_with_tips: round2(cardSales + tips),
    cash_sale_incl_gross: cashSales,
    ubereats: uberEatsSales,
    doordash: doorDashSales,
    cash_and_carry: cashAndCarrySales,
    total_sale: totalSales,
    cash_expenses: 0,
    cash_left: expectedCash,
    actual_cash: actualCash,
    total_cash: actualCash,
    balance: round2(actualCash - expectedCash),
    ubereats_commission_rate: uberEatsSales > 0 ? 1 - UBER_NET_RATIO : 0,
    ubereats_commission: ubereatsCommission,
    doordash_commission_rate: doorDashSales > 0 ? 1 - DOORDASH_NET_RATIO : 0,
    doordash_commission: doordashCommission,
    total_commissions: round2(ubereatsCommission + doordashCommission),
    total_sale_after_commission: netSales,
  }
}

async function main() {
  // R1-R7: only Development, never the Production host.
  const { appEnv, dbHost, databaseUrl } = resolveDatabaseEnvironment(process.env)
  if (appEnv !== 'development') {
    throw new Error('[seed-dev] Refusing to run outside APP_ENV=development.')
  }
  const sql = postgres(databaseUrl, { max: 1, prepare: false })

  try {
    const gate = createAdvisoryDevDbGate(async () => {
      const diagnosticClient = postgres(databaseUrl, { max: 1, prepare: false, connect_timeout: 5 })
      try {
        return extractDbTag(await diagnosticClient.unsafe(DB_TAG_QUERY))
      } finally {
        await diagnosticClient.end({ timeout: 5 })
      }
    }, dbHost)
    await gate()

    const today = new Date()
    const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 1))
    const start = new Date(Date.UTC(end.getUTCFullYear() - HISTORY_YEARS, end.getUTCMonth(), end.getUTCDate()))

    const counts = await sql.begin(async (tx) => {
      for (const store of STORES) {
        await tx`
          insert into stores (key, name, code, timezone, is_active)
          values (${store.key}, ${store.name}, ${store.code}, 'America/Toronto', true)
          on conflict (key) do nothing
        `
      }

      const storeRows = await tx`select id, key from stores where key in ${tx(STORES.map((store) => store.key))}`
      const storeIds = new Map<string, string>(storeRows.map((row) => [String(row.key), String(row.id)]))

      let salesRows = 0
      for (const [index, store] of STORES.entries()) {
        const storeId = storeIds.get(store.key)
        if (!storeId) {
          throw new Error(`[seed-dev] Store ${store.key} was not created.`)
        }

        const random = createRandom(20260101 + index)
        const rows: SaleRow[] = []
        for (let cursor = new Date(start); cursor <= end; cursor = new Date(cursor.getTime() + 86400000)) {
          rows.push(buildSaleRow(storeId, store.base, cursor, random))
        }

        for (let offset = 0; offset < rows.length; offset += BATCH_SIZE) {
          const batch = rows.slice(offset, offset + BATCH_SIZE)
          await tx`
            insert into sales_records_new ${tx(batch as never, ...(Object.keys(batch[0]) as never[]))}
            on conflict (store_id, sale_date) do nothing
          `
        }
        salesRows += rows.length
      }

      let holidayRows = 0
      for (const holiday of HOLIDAYS) {
        await tx`
          insert into event_masters (name, category, description)
          values (${holiday.name}, ${holiday.category}, ${holiday.description})
          on conflict (name) do nothing
        `
        const [master] = await tx`select id from event_masters where name = ${holiday.name}`

        for (let year = start.getUTCFullYear(); year <= end.getUTCFullYear(); year += 1) {
          await tx`
            insert into events (event_master_id, event_date, year)
            values (${master.id}, ${toDateKey(holiday.dateFor(year))}, ${year})
            on conflict (event_master_id, year) do nothing
          `
          holidayRows += 1
        }
      }

      return { salesRows, holidayRows }
    })

    console.log(`[seed-dev] Seeded synthetic data into host ${dbHost}: ${counts.salesRows} sales rows, ${counts.holidayRows} holiday events (existing rows skipped).`)
  } finally {
    await sql.end({ timeout: 5 })
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'seed-dev failed.')
  process.exitCode = 1
})
