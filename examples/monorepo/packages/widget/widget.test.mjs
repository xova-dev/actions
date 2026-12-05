import assert from 'node:assert/strict'
import { test } from 'node:test'
import { widget } from './index.mjs'

test('widget uses the core answer', () => assert.equal(widget(), 'widget-42'))
