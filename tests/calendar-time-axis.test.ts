import assert from 'node:assert/strict'
import test from 'node:test'
import { spanTimeLabel, timeMarkLayout } from '../src/ui/views/view-calendar.ts'

function segment(start: string, end: string) {
  return {
    start: { at: Date.parse(start), dayOnly: false },
    end: { at: Date.parse(end), dayOnly: false },
  }
}

test('日周时间条按两端本地刻度定位，时长仍按实际经过时间计算', (t) => {
  const before = process.env.TZ
  t.after(() => {
    if (before === undefined) delete process.env.TZ
    else process.env.TZ = before
  })
  for (const [zone, day, elapsed] of [
    ['America/Los_Angeles', '2026-03-08', '3h 00m'],
    ['America/Los_Angeles', '2026-11-01', '5h 00m'],
    ['Australia/Lord_Howe', '2026-10-04', '3h 30m'],
    ['Australia/Lord_Howe', '2026-04-05', '4h 30m'],
    ['Asia/Shanghai', '2026-03-08', '4h 00m'],
  ] as const) {
    process.env.TZ = zone
    const span = segment(`${day}T00:30`, `${day}T04:30`)
    const { top, height } = timeMarkLayout(day, span)
    assert.equal(Math.round(top * 14.4), 30)
    assert.equal(Math.round((top + height) * 14.4), 270)
    assert.equal(spanTimeLabel(span), `00:30–04:30 (${elapsed})`)
  }

  process.env.TZ = 'America/Los_Angeles'
  const across = segment('2026-03-07T23:30', '2026-03-09T00:30')
  assert.equal(timeMarkLayout('2026-03-08', across).height, 100)
  assert.equal(timeMarkLayout('2026-03-09', across).top, 0)
  const midnight = segment('2026-11-01T23:00', '2026-11-02T00:00')
  assert.equal(Math.round(timeMarkLayout('2026-11-01', midnight).height * 14.4), 60)
  const fold = segment('2026-11-01T01:50-07:00', '2026-11-01T01:10-08:00')
  assert.equal(timeMarkLayout('2026-11-01', fold).height, 0.5)
  assert.equal(spanTimeLabel(fold), '01:50–01:10 (20m)')
  const repeated = segment('2026-11-01T00:45-07:00', '2026-11-01T01:45-08:00')
  assert.equal(timeMarkLayout('2026-11-01', repeated).labelMode, 'time')
})
