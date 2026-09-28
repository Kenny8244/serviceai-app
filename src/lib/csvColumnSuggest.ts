import { apiService } from '@/services/api'
import {
  applicableCsvSuggestions,
  csvColumnPromptSample,
  inspectCsvColumns,
  type CsvColumnSuggestion,
  type CsvTable,
} from '@/lib/parseCsv'

/** Asks Gemini only when alias mapping missed the name column or left unknown headers. */
export async function loadCsvColumnSuggestions(table: CsvTable): Promise<CsvColumnSuggestion[]> {
  const inspection = inspectCsvColumns(table)
  if (!inspection.missingName && inspection.ignoredHeaders.length === 0) return []
  const sample = csvColumnPromptSample(table)
  const result = await apiService.suggestCsvColumnMap(sample)
  if (!result.available) return []
  return applicableCsvSuggestions(sample.headers, result.suggestions ?? [])
}
