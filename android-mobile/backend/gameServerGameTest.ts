import { promises as fs } from 'node:fs'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import type { MobileGameTestReport } from '../shared/gameServer'

const maximumReportBytes = 256 * 1024
const maximumCases = 1024
const parser = new XMLParser({ ignoreAttributes: false, processEntities: false, parseTagValue: false,
  isArray: name => name === 'testsuite' || name === 'testcase' })

export async function readGameTestReport(file: string, exitCode: number | null, expectedClasses: string[], logs: string[]): Promise<MobileGameTestReport> {
  const empty: MobileGameTestReport = { status: 'incomplete', executed: 0, failed: 0, projectTests: 0, cases: [] }
  const stat = await fs.lstat(file).catch(() => undefined)
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > maximumReportBytes) return empty
  const xml = await fs.readFile(file, 'utf8')
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) return empty
  const suites = parser.parse(xml).testsuite
  if (!Array.isArray(suites) || suites.length !== 1 || !Array.isArray(suites[0].testsuite)) return empty
  const cases = suites[0].testsuite.flatMap((suite: { testcase?: unknown[] }) => suite.testcase ?? [])
  if (!cases.length || cases.length > maximumCases || !logs.some(line => line.includes(` ${cases.length} GAME TESTS COMPLETE IN `))) return empty
  const expected = expectedClasses.map(name => name.split('.').at(-1)!.toLowerCase() + '.')
  const records: MobileGameTestReport['cases'] = []
  let failed = 0
  let projectTests = 0
  for (const row of cases) {
    const name = row?.['@_name']
    if (typeof name !== 'string' || name.length > 240 || !/^[a-z0-9_$.]+$/.test(name) || row.skipped !== undefined) return empty
    const passed = row.failure === undefined && row.error === undefined
    if (!passed) failed++
    if (expected.some(prefix => name.startsWith(prefix))) projectTests++
    const detail = (row.failure ?? row.error)?.['@_message']
    if (records.length < 24) records.push({ name, passed,
      ...(typeof detail === 'string' ? { failure: detail.replace(/[\x00-\x1f]/g, ' ').slice(0, 200) } : {}) })
  }
  const status = !projectTests ? 'incomplete' : failed ? 'failed' : exitCode === 0 ? 'passed' : 'incomplete'
  return { status, executed: cases.length, failed, projectTests, cases: records }
}
