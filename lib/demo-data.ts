import { inArray } from 'drizzle-orm'
import { db } from '@/lib/db'
import { assertDemoDatabaseIsSafe } from '@/lib/demo-mode'
import { DEMO_START_DATE, DEMO_STORE_KEYS, buildDemoSalesRows, getTorontoYesterday, type Random } from '@/lib/demo-sales'
import { aiAnalysisReports, auditLogs, bulkUploadHistories, sales, salesRecordsNew, salesRest, stores } from '@/lib/schema'

const INSERT_CHUNK_SIZE = 500

// Clears sales-derived data and regenerates sample sales for the demo stores.
// Stores, admins, events, and weather data are kept.
export async function resetDemoData(now: Date = new Date(), random: Random = Math.random) {
  assertDemoDatabaseIsSafe()

  if (!db) {
    throw new Error('Database is not configured.')
  }

  const storeRows = await db
    .select({ id: stores.id, key: stores.key })
    .from(stores)
    .where(inArray(stores.key, [...DEMO_STORE_KEYS]))

  if (storeRows.length !== DEMO_STORE_KEYS.length) {
    throw new Error(`Demo stores are missing. Expected keys: ${DEMO_STORE_KEYS.join(', ')}`)
  }

  const endDate = getTorontoYesterday(now)
  const rows = buildDemoSalesRows({
    storeIds: storeRows.map((store) => store.id),
    startDate: DEMO_START_DATE,
    endDate,
    random,
  })

  await db.transaction(async (tx) => {
    await tx.delete(salesRecordsNew)
    await tx.delete(sales)
    await tx.delete(salesRest)
    await tx.delete(aiAnalysisReports)
    await tx.delete(auditLogs)
    await tx.delete(bulkUploadHistories)

    for (let index = 0; index < rows.length; index += INSERT_CHUNK_SIZE) {
      await tx.insert(salesRecordsNew).values(rows.slice(index, index + INSERT_CHUNK_SIZE))
    }
  })

  return {
    startDate: DEMO_START_DATE,
    endDate,
    storeCount: storeRows.length,
    rowCount: rows.length,
  }
}
