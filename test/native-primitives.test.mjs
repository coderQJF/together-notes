import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from '@vue/compiler-sfc'
import postcss from 'postcss'
import { adaptView } from '../scripts/vapor-styles.mjs'

function nativeView(name) {
  const filename = 'src/' + name + '.uvue'
  const source = adaptView(readFileSync(filename, 'utf8'), filename, 'app')
  const { descriptor } = parse(source, { filename })
  const css = postcss.parse(descriptor.styles.map(style => style.content).join('\n'))
  const styles = {}
  css.walkRules(rule => {
    for (const selector of rule.selectors) {
      const declarations = styles[selector] ||= {}
      rule.walkDecls(d => { declarations[d.prop] = d.value })
    }
  })
  return { template: descriptor.template.content, styles }
}

function luminance(hex) {
  assert.match(hex, /^#[0-9a-f]{3}([0-9a-f]{3})?$/i)
  const rgb = hex.length === 4 ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1)
  const [r, g, b] = rgb.match(/../g).map(channel => {
    const c = parseInt(channel, 16) / 255
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4
  })
  return .2126 * r + .7152 * g + .0722 * b
}

test('native tabs center their contents and explicitly contrast each label against its background', () => {
  const { template, styles } = nativeView('components/JellyTabs')
  assert.match(template, /<view\s[^>]*class="[^"]*\btab-button\b/)
  assert.match(template, /<text\s[^>]*class="[^"]*\btab-label\b[^>]*label-active[^>]*dark-selected/)
  const button = styles['.tab-button']
  assert.equal(button['align-items'], 'center')
  assert.equal(button['justify-content'], 'center')
  assert.ok(parseFloat(button['min-height']) >= 44)
  for (const [label, surface] of [
    ['.tab-label', '.jelly-tabs'], ['.label-active', '.indicator'],
    ['.nav-label', '.dock'], ['.nav-selected', '.dock-indicator'],
    ['.dark-label', '.dark-tabs'], ['.dark-selected', '.dark-indicator'],
  ]) {
    const text = luminance(styles[label].color)
    const background = luminance(styles[surface]['background-color'])
    const ratio = (Math.max(text, background) + .05) / (Math.min(text, background) + .05)
    assert.ok(ratio >= 4.5, label + ' on ' + surface + ' has contrast ' + ratio)
  }
})

test('native reader and library reserve space for actions beside long titles', () => {
  for (const [name, column, labels] of [
    ['pages/library/library', '.book-label', ['book-title', 'book-author', 'chapter-label']],
    ['components/ActionListRow', '.row-copy', ['row-title', 'row-metadata']],
    ['pages/reader/reader', '.sheet-caption', ['sheet-title', 'sheet-subtitle', 'chapter-caption']],
  ]) {
    const { template, styles } = nativeView(name)
    assert.equal(styles[column].flex, '1')
    assert.equal(styles[column]['min-width'], '0')
    for (const label of labels) {
      assert.equal(styles['.' + label]['text-overflow'], 'ellipsis')
      const tags = template.match(/<text\s[^>]*>/g).filter(tag => tag.match(/\sclass="([^"]+)"/)?.[1].split(/\s+/).includes(label))
      assert.ok(tags.length && tags.every(tag => tag.includes('max-lines="1"')), label)
    }
  }
})

test('sports and news use shared tabs while topical filters keep a horizontal touch target', () => {
  const sports = nativeView('pages/sports/sports')
  const news = nativeView('pages/news/news')
  for (const [page, options] of [[sports, 'competitionTabs'], [sports, 'modeTabs'], [news, 'channelTabs']]) {
    assert.match(page.template, new RegExp('<JellyTabs\\b[^>]*:options="' + options + '"'))
  }
  assert.doesNotMatch(sports.template, /competition-scroll|competition-chip/)
  assert.equal(sports.styles['.venue-line'].flex, '1')
  assert.equal(sports.styles['.match-stage'].flex, '1')
  assert.match(news.template, /<scroll-view\b[^>]*direction="horizontal"[^>]*class="[^"]*\btrend-scroll\b/)
  assert.match(news.template, /@click="selectTopic\(topic\)"/)
  assert.equal(news.styles['.trend-scroll'].height, news.styles['.trend-chip'].height)
  assert.ok(parseFloat(news.styles['.trend-chip'].height) >= 44)
  for (const label of ['.section-title', '.lead-topic', '.story-topic', '.story-source']) {
    assert.equal(news.styles[label]['white-space'], 'nowrap')
    assert.equal(news.styles[label]['text-overflow'], 'ellipsis')
  }
})

test('account and article text leave room for adjacent actions', () => {
  for (const [name, selectors] of [
    ['components/PhoneBindingCard', ['.heading>view']],
    ['pages/us/us', ['.home-widget-row>view', '.account-heading>view']],
    ['pages/news-detail/news-detail', ['.source-card>view', '.provider-source>view']],
  ]) {
    const source = readFileSync('src/' + name + '.uvue', 'utf8')
    for (const selector of selectors) {
      const rule = source.split(selector + '{')[1].split('}')[0]
      assert.match(rule, /min-width:0/, selector)
      assert.match(rule, /flex:1/, selector)
    }
  }
})

test('the native game launch progress stays centered after viewport unit conversion', () => {
  const { styles } = nativeView('pages/game-player/game-player')
  const state = styles['.native-launch-state']
  assert.equal(state.flex, '1')
  assert.equal(state['align-items'], 'center')
  assert.equal(state['justify-content'], 'center')
})

test('paper editor keeps the title, scope and pin on compact native controls', () => {
  const editor = nativeView('pages/editor/editor')
  const settings = nativeView('components/NoteSettingsFields')
  const paper = nativeView('components/StructuredNoteEditor')
  assert.equal(editor.styles['.paper-title']['font-size'], '21px')
  assert.equal(editor.styles['.paper-meta']['align-items'], 'center')
  assert.ok(parseFloat(editor.styles['.paper-format']['margin-right']) >= 8)
  assert.equal(editor.styles['.paper-settings'].flex, '1')
  assert.match(settings.template, /'compact-pin': compact/)
  const pin = settings.styles['.compact-pin']
  assert.equal(pin.margin, '0')
  assert.equal(pin.padding, '0')
  assert.equal(pin['border-bottom-width'], '0')
  assert.equal(pin['min-height'], settings.styles['.compact-field']['min-height'])
  assert.ok(parseFloat(pin['min-height']) >= 44)
  assert.match(editor.template, /id="tn-page-scroll"/)
  assert.equal(paper.styles['.docked-toolbar'].position, 'fixed')
  assert.ok(parseFloat(paper.styles['.typing-toolbar']['padding-bottom']) <= 8)
  assert.match(paper.template, /bottom: keyboardHeight \+ 'px'/)
})
