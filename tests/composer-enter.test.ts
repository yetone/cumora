import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import * as keyboard from '../src/lib/keyboard'

const source = readFileSync(new URL('../src/next/chat/Composer.tsx', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
})
const composer = {} as { sendsOnEnter: typeof import('../src/next/chat/Composer').sendsOnEnter }
compileFunction(outputText, ['require', 'exports'])((name: string) => (name === '@/lib/keyboard' ? keyboard : {}), composer)

function press(over: { key?: string; shiftKey?: boolean; keyCode?: number; isComposing?: boolean }) {
  let prevented = false
  const { isComposing = false, ...rest } = over
  const e = { key: 'Enter', shiftKey: false, nativeEvent: { isComposing }, preventDefault: () => { prevented = true }, ...rest }
  return { sends: composer.sendsOnEnter(e as never), prevented: () => prevented }
}

describe('the Enter rule the composer and a question card share', () => {
  it('sends on Enter and keeps the newline out', () => {
    const enter = press({})
    assert.equal(enter.sends, true)
    assert.equal(enter.prevented(), true)
  })

  it('leaves Enter to the input method while it composes', () => {
    for (const composing of [{ isComposing: true }, { keyCode: 229 }, { key: 'Process' }]) {
      const e = press(composing)
      assert.equal(e.sends, false, JSON.stringify(composing))
      assert.equal(e.prevented(), false, `${JSON.stringify(composing)}: the input method needs the key`)
    }
  })

  it('breaks the line on Shift+Enter and ignores other keys', () => {
    assert.equal(press({ shiftKey: true }).sends, false)
    assert.equal(press({ key: 'a' }).sends, false)
  })
})
