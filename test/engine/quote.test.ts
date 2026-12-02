import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { quoteIdent, sqlString, sqlLiteral } from '../../src/engine/quote.ts';

describe('quoteIdent', () => {
  it('wraps a name in backticks', () => {
    assert.equal(quoteIdent('order'), '`order`');
  });

  it('doubles embedded backticks', () => {
    assert.equal(quoteIdent('a`b'), '`a``b`');
  });
});

describe('sqlString', () => {
  it('escapes quotes and backslashes', () => {
    assert.equal(sqlString("a'b\\c"), "'a\\'b\\\\c'");
  });
});

describe('sqlLiteral', () => {
  it('renders null, numbers, strings, and hex bytes', () => {
    assert.equal(sqlLiteral(null), 'NULL');
    assert.equal(sqlLiteral(12), '12');
    assert.equal(sqlLiteral("a'b"), "'a\\'b'");
    assert.equal(sqlLiteral(Buffer.from([0x0a, 0xff])), "X'0AFF'");
  });
});
