import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listArtifacts } from '../lib/artifacts.js'

function tmp() {
  return mkdtempSync(join(tmpdir(), 'hone-artifacts-'))
}

function write(path, content = '') {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content, 'utf8')
}

test('listArtifacts scans skills, profile plugins and always-on rules (live, no registry)', () => {
  const dir = tmp()
  try {
    const home = join(dir, 'home')
    const dshHome = join(dir, 'dsh')
    const profileDir = join(dshHome, 'profiles', 'desktop')
    const cwd = join(dir, 'project')

    write(join(home, '.agents', 'skills', 'pi-refactor', 'SKILL.md'), '---\nname: pi-refactor\n---\n')
    write(join(home, '.agents', 'skills', 'rule-optimization', 'SKILL.md'), '---\nname: rule-optimization\n---\n')
    mkdirSync(join(home, '.agents', 'skills', 'no-skill-file'), { recursive: true })
    write(join(home, '.agents', 'skills', '.hidden', 'SKILL.md'), 'hidden')
    write(join(home, '.agents', 'user-core.md'), 'core')
    write(join(dshHome, 'AGENTS.md'), 'rules')
    write(join(cwd, 'AGENTS.md'), 'project rules')
    write(join(profileDir, 'package.json'), JSON.stringify({
      name: 'p',
      dependencies: {
        'dsh-hone': 'file:C:/Users/x/.dsh/plugins/dsh-hone',
        'dsh-pi-pipeline': 'link:C:/Tools/dsh-pi-pipeline',
        '@local/tool': 'link:C:/Tools/tool',
        '@deepseek-ai/dsh-base': '1.0.0',
        lodash: '4.0.0',
      },
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-hone', 'dsh-pi-panel'] } },
    }))

    const inv = listArtifacts({ home, dshHome, profileDir, cwd })
    assert.equal(inv.profile, 'desktop')
    assert.deepEqual(inv.skills, ['pi-refactor', 'rule-optimization'], '只列带 SKILL.md 的目录，忽略无 SKILL 与隐藏目录')
    const plugins = Object.fromEntries(inv.plugins.map((p) => [p.name, p.path]))
    assert.deepEqual(Object.keys(plugins).sort(), ['@local/tool', 'dsh-hone', 'dsh-pi-panel', 'dsh-pi-pipeline'])
    assert.equal(plugins['dsh-pi-pipeline'], 'C:/Tools/dsh-pi-pipeline')
    assert.equal(plugins['@local/tool'], 'C:/Tools/tool')
    assert.equal(plugins['dsh-hone'], 'C:/Users/x/.dsh/plugins/dsh-hone')
    assert.equal(plugins['dsh-pi-panel'], undefined, '非核心 bundle 没有本地路径时也要列出')
    assert.equal(plugins['@deepseek-ai/dsh-base'], undefined, 'DSH 自带 bundle 不算可落位物件')
    assert.deepEqual(inv.rules, [
      join(home, '.agents', 'user-core.md'),
      join(dshHome, 'AGENTS.md'),
      join(cwd, 'AGENTS.md'),
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('listArtifacts falls back to the source plugin directory when the profile manifest is missing', () => {
  const dir = tmp()
  try {
    const home = join(dir, 'home')
    const dshHome = join(dir, 'dsh')
    const profileDir = join(dshHome, 'profiles', 'desktop')
    mkdirSync(join(dshHome, 'plugins', 'dsh-hone'), { recursive: true })
    mkdirSync(join(dshHome, 'plugins', 'dsh-pi-pipeline'), { recursive: true })

    const inv = listArtifacts({ home, dshHome, profileDir })
    assert.deepEqual(inv.plugins.map((p) => p.name), ['dsh-hone', 'dsh-pi-pipeline'])
    assert.equal(inv.plugins[0].path, join(dshHome, 'plugins', 'dsh-hone'))
    assert.deepEqual(inv.skills, [])
    assert.deepEqual(inv.rules, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('listArtifacts tolerates a broken profile manifest and missing directories', () => {
  const dir = tmp()
  try {
    const home = join(dir, 'home')
    const dshHome = join(dir, 'dsh')
    const profileDir = join(dshHome, 'profiles', 'desktop')
    write(join(profileDir, 'package.json'), '{ not json')

    assert.doesNotThrow(() => listArtifacts({ home, dshHome, profileDir }))
    const inv = listArtifacts({ home, dshHome, profileDir })
    assert.deepEqual(inv.skills, [])
    assert.deepEqual(inv.plugins, [])
    assert.deepEqual(inv.rules, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
