import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getDemoDbHost } from '../lib/demo-db-host.mjs'

test('accepts a bare host name', () => {
  assert.equal(getDemoDbHost('ep-cool-sun-123.us-east-2.aws.neon.tech'), 'ep-cool-sun-123.us-east-2.aws.neon.tech')
})

test('extracts the host from a connection URL and drops credentials', () => {
  assert.equal(
    getDemoDbHost('postgresql://user:secret@ep-cool-sun-123.us-east-2.aws.neon.tech/neondb?sslmode=require'),
    'ep-cool-sun-123.us-east-2.aws.neon.tech',
  )
})

test('treats direct and pooled endpoints of the same project as equal', () => {
  assert.equal(
    getDemoDbHost('postgresql://u:p@ep-cool-sun-123-pooler.us-east-2.aws.neon.tech/neondb'),
    getDemoDbHost('ep-cool-sun-123.us-east-2.aws.neon.tech'),
  )
})

test('ignores case and surrounding quotes', () => {
  assert.equal(getDemoDbHost(" 'EP-Cool-Sun-123.neon.tech' "), 'ep-cool-sun-123.neon.tech')
})

test('returns null for missing or malformed values', () => {
  assert.equal(getDemoDbHost(undefined), null)
  assert.equal(getDemoDbHost('   '), null)
  assert.equal(getDemoDbHost('postgresql://'), null)
  assert.equal(getDemoDbHost('ep-cool-sun-123.neon.tech/neondb'), null)
  assert.equal(getDemoDbHost('localhost'), null)
})
