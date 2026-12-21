import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parse } from '@vue/compiler-sfc'
import postcss from 'postcss'
import { adaptView } from '../scripts/vapor-styles.mjs'

function android(file) {
  const view = adaptView(readFileSync(file, 'utf8'), file, 'app')
  const { descriptor, errors } = parse(view, { filename: file })
  assert.deepEqual(errors, [])
  const css = postcss.parse(descriptor.styles.map(style => style.content).join('\n'))
  return {
    template: descriptor.template.content,
    style(selector) {
      const result = {}
      css.walkRules(rule => {
        if (rule.selectors.includes(selector)) rule.walkDecls(d => { result[d.prop] = d.value })
      })
      return result
    },
  }
}

test('long AI model names and drafts shrink before the fixed actions in the native layout', () => {
  const { template, style } = android('src/pages/ai-chat/ai-chat.uvue')
  assert.match(template, /<text\b[^>]*max-lines="1"[^>]*>\s*{{ config\.model }}/)
  const name = style('.model-name')
  assert.equal(name['text-overflow'], 'ellipsis')
  assert.equal(name['white-space'], 'nowrap')
  for (const selector of ['.model-name', '.write', '.working']) {
    assert.equal(parseFloat(style(selector).flex), 1, selector)
    assert.equal(parseFloat(style(selector)['min-width']), 0, selector)
  }
  for (const selector of ['.settings', '.icon-action']) {
    const action = style(selector)
    assert.equal(action['flex-shrink'], '0')
    assert.ok(parseFloat(action.width) >= 44 && parseFloat(action.height) >= 44)
  }
  assert.match(template, /class="[^"]*\beye left-eye\b/)
  assert.match(template, /class="[^"]*\beye right-eye\b/)
  assert.doesNotMatch(android('src/components/ChatIcon.uvue').template, /<text\b/)
})

test('image removal keeps its smaller visible circle inside the Android thumbnail', () => {
  const page = android('src/pages/ai-chat/ai-chat.uvue')
  assert.match(page.template, /<ImageRemoveButton\b[^>]*@remove="removePhoto"/)
  assert.equal(page.style('.photo').position, 'relative')
  const { template, style } = android('src/components/ImageRemoveButton.uvue')
  assert.match(template, /<ActionIcon\b[^>]*kind="close"/)
  const hit = style('.remove-hit')
  const dot = style('.remove-dot')
  assert.equal(hit.position, 'absolute')
  assert.equal(parseFloat(hit.right), 0)
  assert.equal(parseFloat(hit.top), 0)
  for (const key of ['width', 'height']) {
    assert.ok(parseFloat(hit[key]) >= 44)
    assert.ok(parseFloat(dot[key]) <= 24)
  }
})

test('the Android privacy dialog can scroll and separates the consent and exit actions', () => {
  const { template, style } = android('src/pages/privacy/privacy.uvue')
  assert.match(template, /<scroll-view\b[^>]*direction="vertical"/)
  assert.match(template, /<LegalLinks\b/)
  assert.match(template, /<button\b[^>]*open-type="agreePrivacyAuthorization"/)
  for (const selector of ['.accept', '.decline']) assert.ok(parseFloat(style(selector).height) >= 44)
  assert.ok(parseFloat(style('.decline')['margin-top']) > 0)
})
