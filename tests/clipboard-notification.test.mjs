import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const read = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')
const utility = read('renderer/src/function/utils/systemUtil.ts')
const viewer = read('renderer/src/components/ViewerCom.vue')
const chat = read('renderer/src/pages/Chat.vue')
const ipc = read('electron/function/ipc.ts')
const option = read('renderer/src/function/option.ts')
const notify = read('renderer/src/function/notify.ts')

function testClipboard(write) {
    const code = utility.match(/let imageClipboardGeneration = 0[\s\S]*?\n\}/)?.[0]
    assert.ok(code)
    const window = {
        ClipboardItem: class {
            constructor(items) {
                this.items = items
            }
        },
        navigator: { clipboard: { write } },
    }
    return new Function('window', 'backend', 'copyToClipboard',
        stripTypeScriptTypes(code.replace('export ', '')) + '\nreturn copyImageToClipboard',
    )(window, { type: 'electron' }, write)
}

test('PNG write is requested before asynchronous decoding completes', async () => {
    const load = Promise.withResolvers()
    const png = new Blob([Uint8Array.of(137, 80, 78, 71)], { type: 'image/png' })
    let written
    const copy = testClipboard(async ([item]) => { written = item.items['image/png'] })
    const result = copy(() => load.promise)
    assert.ok(written instanceof Promise)
    load.resolve(png)
    await result
    assert.equal(await written, png)
})

test('a newer request invalidates a prior PNG awaiting decode', async () => {
    const old = Promise.withResolvers()
    const delivered = []
    const copy = testClipboard(async ([item]) => delivered.push(await item.items['image/png']))
    const png = new Blob(['new'], { type: 'image/png' })
    const stale = assert.rejects(copy(() => old.promise), { name: 'AbortError' })
    await copy(async () => png)
    old.resolve(new Blob(['old'], { type: 'image/png' }))
    await stale
    assert.deepEqual(delivered, [png])
})

test('decode and clipboard errors are returned to the image actions', async () => {
    const copy = testClipboard(async ([item]) => await item.items['image/png'])
    await assert.rejects(copy(async () => undefined), /图片转换失败/)
    const denied = testClipboard(async () => { throw new DOMException('denied', 'NotAllowedError') })
    await assert.rejects(denied(async () => { throw Error('decode failed') }), { name: 'NotAllowedError' })
    assert.match(chat, /menuDisplay\.copy = false\s*tags\.value\.menuDisplay\.copyImg = true/)
    assert.match(viewer, /async function editCopy\(\) \{\s*await copy\(\)/)
    assert.match(viewer, /async function downloadCanvas\(\)[\s\S]*?catch \(error\)[\s\S]*?下载失败/)
})

test('notification defaults off and Windows adds reminder without removing quick reply', () => {
    assert.match(option, /notice_persist: false/)
    assert.match(notify, /getOption\('notice_persist'\) === true/)
    assert.match(ipc, /const isPersist = data\.is_persist === true/)
    const win = ipc.match(/if \(process\.platform === 'win32'\) \{[\s\S]*?(const scenario = [^\n]+)[\s\S]*?toastXml: `([\s\S]*?)`,/)
    assert.ok(win)
    const format = new Function(stripTypeScriptTypes(
        'function format(isPersist, data) { const iconUrl = data.icon\n' + win[1] +
        '\nreturn `' + win[2] + '`\n}',
    ) + '\nreturn format')()
    const data = { icon: '', title: 'test', body: 'test' }
    assert.doesNotMatch(format(false, data), /scenario=/)
    assert.match(format(true, data), /<toast scenario="reminder"/)
    for (const enabled of [false, true]) {
        assert.match(format(enabled, data), /hint-inputId="quick"/)
    }
})
