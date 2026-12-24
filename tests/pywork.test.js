import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractPythonWork } from '../lib/pywork.js'

const scriptsOf = (command, cwd) => extractPythonWork(command, cwd).scripts

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'hone-pywork-'))
  const a = join(dir, 'a.py')
  const b = join(dir, 'b.py')
  const spaced = join(dir, 'with space.py')
  for (const p of [a, b, spaced]) writeFileSync(p, 'print(1)', 'utf8')
  return { dir, a, b, spaced }
}

test('extract py scripts: python forms (direct, full path, -X utf8, quoted) resolve against cwd', () => {
  const { dir, a, b, spaced } = setup()
  try {
    assert.deepEqual(scriptsOf(`python "${a}" --x`, dir), [a])
    assert.deepEqual(scriptsOf(`python -X utf8 ${b}`, dir), [b])
    assert.deepEqual(scriptsOf(`& 'C:\\Dev\\Runtimes\\Python\\python.exe' -X utf8 "${spaced}" 2>&1`, dir), [spaced])
    assert.deepEqual(scriptsOf('python .\\a.py', dir), [a], '相对路径按 cwd 解析')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('extract py scripts: inline python is skipped; code strings containing .py do not count', () => {
  const { dir, a } = setup()
  try {
    assert.deepEqual(scriptsOf(`python -c "print('${a.replace(/\\/g, '/')}')"`, dir), [], 'inline 代码参数里的 .py 不算脚本运行')
    assert.deepEqual(scriptsOf('python -X utf8 -c "import json; print(1)"', dir), [])
    assert.deepEqual(scriptsOf(`python -c "print(1)" ; python "${a}"`, dir), [a], '分号后的真实脚本仍要抓到')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('extract py work: inline python -c code is captured as a scenario (not a script path)', () => {
  const { dir } = setup()
  try {
    const work = extractPythonWork('python -c "print(1)"', dir)
    assert.deepEqual(work.scripts, [])
    assert.deepEqual(work.inline, ['print(1)'])
    const two = extractPythonWork('python -c "a=1" ; python -c "b=2"', dir)
    assert.deepEqual(two.inline, ['a=1', 'b=2'])
    const mixed = extractPythonWork('python -c "a=1" ; python -m pytest', dir)
    assert.deepEqual(mixed.inline, ['a=1'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('extract py work: python reading stdin captures here-string / heredoc code', () => {
  const { dir } = setup()
  try {
    const here = extractPythonWork("@'\nprint('hi')\n'@ | python -", dir)
    assert.deepEqual(here.inline, ["print('hi')"], 'here-string 喂给 python - 的代码也应入账')
    const heredoc = extractPythonWork("python - <<'PY'\nprint(2)\nPY", dir)
    assert.deepEqual(heredoc.inline, ['print(2)'], 'bash 风格 heredoc 也兼容')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('extract py scripts: non-python commands, globs, and missing files are ignored', () => {
  const { dir, a } = setup()
  try {
    assert.deepEqual(scriptsOf(`Get-Content "${a}"`, dir), [], '非 python 命令不记')
    assert.deepEqual(scriptsOf('python .\\*.py', dir), [], 'glob 不记')
    assert.deepEqual(scriptsOf('python .\\missing.py', dir), [], '磁盘上不存在的路径不记')
    assert.deepEqual(scriptsOf('python --version', dir), [])
    assert.deepEqual(scriptsOf('', dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('extract py scripts: cd before python resolves the relative script; $py variable works too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-pywork-cd-'))
  try {
    const sub = join(dir, 'sub')
    mkdirSync(sub, { recursive: true })
    const local = join(sub, 'local.py')
    const varScript = join(dir, 'var.py')
    writeFileSync(local, 'print(1)', 'utf8')
    writeFileSync(varScript, 'print(2)', 'utf8')

    assert.deepEqual(scriptsOf(`cd "${sub}"; python local.py`, dir), [local], 'cd 后相对路径按 cd 的目录解析')
    assert.deepEqual(scriptsOf(`cd "${sub}"; python local.py; cd ..; python var.py`, dir), [local, varScript], '链式 cd 要逐条生效')
    assert.deepEqual(
      scriptsOf(`$py='C:\\Dev\\Runtimes\\Python\\python.exe'; & $py -X utf8 '${varScript}'`, dir),
      [varScript],
      '$py 变量指向 python 时也要识别',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
