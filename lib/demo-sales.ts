// Pure sample-data generation for the demo environment. No database access here.

export const DEMO_STORE_KEYS = ['st-clair', 'woodbridge'] as const
export const DEMO_START_DATE = '2021-01-01'

const UBER_EATS_COMMISSION_RATE = 0.23
const DOORDASH_COMMISSION_RATE = 0.15
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export type Random = () => number

export type DemoDailyInput = {
  grossSale: number
  cardWithoutTips: number
  paidOut: number
  ubereats: number
  doordash: number
  cashAndCarry: number
  actualCash: number
}

export type DemoSalesRow = {
  storeId: string
  saleDate: string
  dayOfWeek: string
  grossSale: number
  cardWithoutTips: number
  paidOut: number
  cardWithTips: number
  cashSaleInclGross: number
  ubereats: number
  doordash: number
  cashAndCarry: number
  totalSale: number
  cashLeft: number
  actualCash: number
  totalCash: number
  balance: number
  ubereatsCommissionRate: number
  ubereatsCommission: number
  doordashCommissionRate: number
  doordashCommission: number
  totalCommissions: number
  totalSaleAfterCommission: number
  weeklyTotalSales: number
  weeklyCashTotal: number
  weeklySalesAfterCommission: number
}

function money(value: number): number {
  return Math.round(value * 100) / 100
}

// Returns a random amount in [0, max] rounded to cents.
function randomUpTo(random: Random, max: number): number {
  return money(random() * max)
}

// Input constraints: card <= gross, so cash = gross - card >= 0;
// paid out <= card and paid out <= cash, so cash left is never negative.
export function generateDemoDailyInput(random: Random): DemoDailyInput {
  const grossSale = randomUpTo(random, 5000)
  const cardWithoutTips = randomUpTo(random, Math.min(4000, grossSale))
  const cashSale = money(grossSale - cardWithoutTips)
  const paidOut = randomUpTo(random, Math.min(500, cardWithoutTips, cashSale))

  return {
    grossSale,
    cardWithoutTips,
    paidOut,
    ubereats: randomUpTo(random, 7000),
    doordash: randomUpTo(random, 4000),
    cashAndCarry: randomUpTo(random, 500),
    actualCash: randomUpTo(random, 3000),
  }
}

// Derived columns follow docs/01_db_schema.md (6.1) and the sales_records_new mapping agreed for the demo.
export function calculateDemoDailyColumns(input: DemoDailyInput) {
  const cashSaleInclGross = money(input.grossSale - input.cardWithoutTips)
  const cashLeft = money(cashSaleInclGross - input.paidOut)
  const totalCash = money(input.actualCash + input.cashAndCarry)
  const totalSale = money(input.cardWithoutTips + cashSaleInclGross + input.ubereats + input.doordash + input.cashAndCarry)
  const ubereatsCommission = money(input.ubereats * UBER_EATS_COMMISSION_RATE)
  const doordashCommission = money(input.doordash * DOORDASH_COMMISSION_RATE)
  const totalCommissions = money(ubereatsCommission + doordashCommission)

  return {
    cardWithTips: money(input.cardWithoutTips + input.paidOut),
    cashSaleInclGross,
    totalSale,
    cashLeft,
    totalCash,
    balance: money(input.actualCash + cashLeft),
    ubereatsCommissionRate: UBER_EATS_COMMISSION_RATE,
    ubereatsCommission,
    doordashCommissionRate: DOORDASH_COMMISSION_RATE,
    doordashCommission,
    totalCommissions,
    totalSaleAfterCommission: money(totalSale - totalCommissions),
  }
}

// Returns the YYYY-MM-DD date that is "yesterday" in Toronto (America/Toronto), where the demo is run.
export function getTorontoYesterday(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Toronto',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const value = (type: string) => parts.find((part) => part.type === type)!.value
  const today = new Date(`${value('year')}-${value('month')}-${value('day')}T00:00:00Z`)
  today.setUTCDate(today.getUTCDate() - 1)
  return today.toISOString().slice(0, 10)
}

function listDates(startDate: string, endDate: string): string[] {
  const dates: string[] = []
  const cursor = new Date(`${startDate}T00:00:00Z`)
  const last = new Date(`${endDate}T00:00:00Z`).getTime()

  while (cursor.getTime() <= last) {
    dates.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }

  return dates
}

// Weeks run Monday to Sunday. Returns the Monday's date for a given YYYY-MM-DD.
function getWeekStart(date: string): string {
  const day = new Date(`${date}T00:00:00Z`)
  const daysFromMonday = (day.getUTCDay() + 6) % 7
  day.setUTCDate(day.getUTCDate() - daysFromMonday)
  return day.toISOString().slice(0, 10)
}

export function buildDemoSalesRows(params: {
  storeIds: string[]
  startDate: string
  endDate: string
  random: Random
}): DemoSalesRow[] {
  const rows: DemoSalesRow[] = []

  for (const storeId of params.storeIds) {
    const storeRows: DemoSalesRow[] = []

    for (const saleDate of listDates(params.startDate, params.endDate)) {
      const input = generateDemoDailyInput(params.random)
      const derived = calculateDemoDailyColumns(input)

      storeRows.push({
        storeId,
        saleDate,
        dayOfWeek: WEEKDAY_NAMES[new Date(`${saleDate}T00:00:00Z`).getUTCDay()],
        grossSale: input.grossSale,
        cardWithoutTips: input.cardWithoutTips,
        paidOut: input.paidOut,
        ubereats: input.ubereats,
        doordash: input.doordash,
        cashAndCarry: input.cashAndCarry,
        actualCash: input.actualCash,
        ...derived,
        weeklyTotalSales: 0,
        weeklyCashTotal: 0,
        weeklySalesAfterCommission: 0,
      })
    }

    // Weekly columns hold the sum of the Monday-Sunday week each row belongs to.
    const weekly = new Map<string, { totalSales: number; cashTotal: number; salesAfterCommission: number }>()
    for (const row of storeRows) {
      const weekStart = getWeekStart(row.saleDate)
      const total = weekly.get(weekStart) ?? { totalSales: 0, cashTotal: 0, salesAfterCommission: 0 }
      total.totalSales = money(total.totalSales + row.totalSale)
      total.cashTotal = money(total.cashTotal + row.totalCash)
      total.salesAfterCommission = money(total.salesAfterCommission + row.totalSaleAfterCommission)
      weekly.set(weekStart, total)
    }

    for (const row of storeRows) {
      const total = weekly.get(getWeekStart(row.saleDate))!
      row.weeklyTotalSales = total.totalSales
      row.weeklyCashTotal = total.cashTotal
      row.weeklySalesAfterCommission = total.salesAfterCommission
    }

    rows.push(...storeRows)
  }

  return rows
}
