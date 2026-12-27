import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CARMEN_SH = path.join(REPO_ROOT, 'carmen.sh');
const INSTALL_SH = path.join(REPO_ROOT, 'install.sh');
const CARMEN_PS1 = path.join(REPO_ROOT, 'carmen.ps1');
const CI_YML = path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml');

test('Fase 7: carmen.sh and install.sh remain strictly Bash 3.2 compatible (macOS safe)', () => {
  for (const filePath of [CARMEN_SH, INSTALL_SH]) {
    const content = fs.readFileSync(filePath, 'utf8');
    const name = path.basename(filePath);
    assert.doesNotMatch(content, /\bdeclare\s+-A\b/, `${name} must not use Bash 4+ associative arrays (declare -A)`);
    assert.doesNotMatch(content, /\b(?:mapfile|readarray)\b/, `${name} must not use Bash 4+ mapfile/readarray`);
    assert.doesNotMatch(content, /\$\{[A-Za-z_][A-Za-z0-9_]*,,\}/, `${name} must not use Bash 4+ \${var,,}`);
    assert.doesNotMatch(content, /\$\{[A-Za-z_][A-Za-z0-9_]*\^\^\}/, `${name} must not use Bash 4+ \${var^^}`);
    assert.doesNotMatch(content, /\|&/, `${name} must not use Bash 4+ |& pipe shorthand`);
  }
});

test('Fase 7: carmen.sh detects Ubuntu, Debian, Fedora, Arch, and macOS (Intel/Apple Silicon) accurately', () => {
  if (process.platform === 'win32') return;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-fase7-distro-'));
  try {
    const cases: Array<{
      label: string;
      unameS: string;
      unameM: string;
      osRelease?: string;
      macVersion?: string;
      expectedOs: string;
      expectedDistro: string;
      expectedArch: string;
      expectedCmdPattern: RegExp;
    }> = [
      {
        label: 'Ubuntu 24.04',
        unameS: 'Linux',
        unameM: 'x86_64',
        osRelease: 'ID=ubuntu\nVERSION_ID="24.04"\n',
        expectedOs: 'linux',
        expectedDistro: 'ubuntu',
        expectedArch: 'x86_64',
        expectedCmdPattern: /apt-get/,
      },
      {
        label: 'Debian 12',
        unameS: 'Linux',
        unameM: 'x86_64',
        osRelease: 'ID=debian\nVERSION_ID="12"\n',
        expectedOs: 'linux',
        expectedDistro: 'debian',
        expectedArch: 'x86_64',
        expectedCmdPattern: /apt-get/,
      },
      {
        label: 'Fedora 41',
        unameS: 'Linux',
        unameM: 'x86_64',
        osRelease: 'ID=fedora\nVERSION_ID=41\n',
        expectedOs: 'linux',
        expectedDistro: 'fedora',
        expectedArch: 'x86_64',
        expectedCmdPattern: /dnf/,
      },
      {
        label: 'Arch Linux',
        unameS: 'Linux',
        unameM: 'x86_64',
        osRelease: 'ID=arch\n',
        expectedOs: 'linux',
        expectedDistro: 'arch',
        expectedArch: 'x86_64',
        expectedCmdPattern: /pacman/,
      },
      {
        label: 'macOS Intel',
        unameS: 'Darwin',
        unameM: 'x86_64',
        macVersion: '14.5',
        expectedOs: 'macos',
        expectedDistro: 'macos',
        expectedArch: 'x86_64',
        expectedCmdPattern: /brew install --cask docker/,
      },
      {
        label: 'macOS Apple Silicon',
        unameS: 'Darwin',
        unameM: 'arm64',
        macVersion: '15.2',
        expectedOs: 'macos',
        expectedDistro: 'macos',
        expectedArch: 'arm64',
        expectedCmdPattern: /brew install --cask docker/,
      },
    ];

    for (const c of cases) {
      const osRelPath = path.join(tmpDir, `${c.expectedDistro}-${c.expectedArch}.os-release`);
      if (c.osRelease) fs.writeFileSync(osRelPath, c.osRelease, 'utf8');

      // Use CARMEN_DOCKER_BIN to simulate missing docker while preserving POSIX utilities on PATH
      const res = spawnSync('bash', [CARMEN_SH, 'doctor', '--json'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          CARMEN_DOCKER_BIN: '__missing_docker_bin__',
          CARMEN_UNAME_S: c.unameS,
          CARMEN_UNAME_M: c.unameM,
          CARMEN_OS_RELEASE_FILE: c.osRelease ? osRelPath : '/nonexistent',
          CARMEN_MACOS_VERSION: c.macVersion || '',
        },
      });
      const parsed = JSON.parse(res.stdout) as {
        ok: boolean;
        noSilentDowngrade: boolean;
        platform: {
          os: string;
          distro: string;
          arch: string;
          minVersionOk: string;
          installCommand: string;
        };
      };
      assert.equal(parsed.noSilentDowngrade, true, `${c.label}: missing noSilentDowngrade`);
      assert.equal(parsed.platform.os, c.expectedOs, `${c.label}: os mismatch`);
      assert.equal(parsed.platform.distro, c.expectedDistro, `${c.label}: distro mismatch`);
      assert.equal(parsed.platform.arch, c.expectedArch, `${c.label}: arch mismatch`);
      assert.equal(parsed.platform.minVersionOk, 'true', `${c.label}: minVersionOk should be true`);
      assert.match(parsed.platform.installCommand, c.expectedCmdPattern, `${c.label}: installCommand mismatch`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Fase 7: carmen.sh doctor --json reports full capabilities when healthy and fails clearly without docker (no silent downgrade)', () => {
  if (process.platform === 'win32') return;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-fase7-doctor-'));
  const fakeBin = path.join(tmpDir, 'bin');
  const fakeDocker = path.join(fakeBin, 'docker');
  const envPath = path.join(tmpDir, 'missing.env');
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.writeFileSync(
    fakeDocker,
    [
      '#!/usr/bin/env bash',
      'case "${1:-}" in',
      '  --version) echo "Docker version 27.3.1, build mock"; exit 0 ;;',
      '  info) exit 0 ;;',
      '  compose) [ "${2:-}" = "version" ] && echo "Docker Compose version v2.29.7" && exit 0 ;;',
      'esac',
      'exit 1',
    ].join('\n') + '\n',
    { mode: 0o755 }
  );

  try {
    // 1. Healthy mock docker
    const okRes = spawnSync('bash', [CARMEN_SH, 'doctor', '--json', '--env-file', envPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env, CARMEN_DOCKER_BIN: fakeDocker },
    });
    assert.equal(okRes.status, 0, `doctor failed unexpectedly: ${okRes.stdout}\n${okRes.stderr}`);
    const okJson = JSON.parse(okRes.stdout) as {
      ok: boolean;
      noSilentDowngrade: boolean;
      docker: { installed: boolean; running: boolean; composeV2: boolean };
      capabilities: { osSandbox: string; chromiumVerifier: string; postgres16: boolean };
    };
    assert.equal(okJson.ok, true);
    assert.equal(okJson.noSilentDowngrade, true);
    assert.equal(okJson.docker.installed, true);
    assert.equal(okJson.docker.running, true);
    assert.equal(okJson.docker.composeV2, true);
    assert.equal(okJson.capabilities.postgres16, true);
    assert.equal(fs.existsSync(envPath), false, 'doctor must never create or mutate .env silently');

    // 2. Missing docker (keep POSIX utilities intact on PATH!)
    const badRes = spawnSync('bash', [CARMEN_SH, 'doctor', '--json', '--env-file', envPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env, CARMEN_DOCKER_BIN: '__missing_docker_bin__' },
    });
    assert.notEqual(badRes.status, 0, 'doctor without docker must exit non-zero');
    const badJson = JSON.parse(badRes.stdout) as {
      ok: boolean;
      noSilentDowngrade: boolean;
      capabilities: { osSandbox: string };
      issues: string;
    };
    assert.equal(badJson.ok, false);
    assert.equal(badJson.noSilentDowngrade, true);
    assert.equal(badJson.capabilities.osSandbox, 'BLOCKED');
    assert.match(badJson.issues, /Docker not installed/);
    assert.equal(fs.existsSync(envPath), false, 'doctor must not create downgraded .env when docker is missing');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Fase 7: carmen.ps1 implements doctor, admin, WSL2/winget prerequisite offer, and browser open controls', () => {
  const ps1 = fs.readFileSync(CARMEN_PS1, 'utf8');
  for (const token of [
    '"doctor"',
    '"admin"',
    'Get-WindowsPlatformInfo',
    'Test-Wsl2Status',
    'wsl.exe',
    'winget',
    'Docker.DockerDesktop',
    'Start-Process',
    'SkipAdmin',
    'NoBrowser',
    'InstallPrereqs',
    'noSilentDowngrade',
    'scripts/create-admin.ts',
  ]) {
    assert.ok(ps1.includes(token), `carmen.ps1 missing required Fase 7 token: ${token}`);
  }

  if (process.platform === 'win32') {
    const helpRes = spawnSync('pwsh', ['-NoProfile', '-File', CARMEN_PS1, 'help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(helpRes.status, 0, `carmen.ps1 help failed: ${helpRes.stderr}`);
    assert.match(helpRes.stdout, /\bdoctor\b/);
    assert.match(helpRes.stdout, /\badmin\b/);
  }
});

test('Fase 7: GitHub Actions CI checks /app/scripts/create-admin.ts and defines Linux/macOS/Windows installer matrix', () => {
  const ci = fs.readFileSync(CI_YML, 'utf8');
  assert.ok(ci.includes('/app/scripts/create-admin.ts'), 'Gate 10 must verify /app/scripts/create-admin.ts');
  assert.ok(!ci.includes('/app/skills/development/fullstack-development/SKILL.md'), 'Gate 10 must not expect removed private skill file');
  for (const runner of ['ubuntu-24.04', 'macos-15', 'macos-15-intel', 'windows-latest']) {
    assert.ok(ci.includes(runner), `CI matrix missing runner: ${runner}`);
  }
  assert.ok(ci.includes('UNTESTED_ON_HOSTED_RUNNER'), 'CI matrix must honestly flag hosted-runner Docker Desktop limits');
});
