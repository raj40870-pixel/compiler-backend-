import { spawn } from 'child_process';
import os from 'os';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import {
  BASE_ENV,
  checkDockerAvailable,
  getPythonCmd,
  getJavaClassName,
  injectStdoutUnbuffering,
  CS_PROJ_CONTENT,
  resolveCmd,
  compilerExists
} from './runnerHelper';

interface ExecutionResult {
  stdout: string;
  stderr: string;
}

const RUNS_DIR = path.resolve(__dirname, '..', '..', 'bin', 'runs');

// Spawns process directly and captures output to completion
function executeProcess(
  cmd: string,
  args: string[],
  cwd: string,
  stdinText = '',
  timeoutMs = 20000
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const resolvedCmd = resolveCmd(cmd);
    const useShell = process.platform === 'win32' && (resolvedCmd.endsWith('.cmd') || resolvedCmd.endsWith('.bat'));
    const child = spawn(resolvedCmd, args, { cwd, env: BASE_ENV, shell: useShell });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch (_) { }
    }, timeoutMs);

    if (stdinText && child.stdin) {
      child.stdin.write(stdinText);
      child.stdin.end();
    }

    child.stdout?.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr?.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + `\nFailed to start process: ${err.message}`, timedOut });
    });
  });
}

export class CodeRunnerService {
  static async execute(
    code: string,
    language: string,
    input: string = ''
  ): Promise<ExecutionResult> {
    const lang = language.toLowerCase();
    const isDocker = checkDockerAvailable();

    if (isDocker) {
      return this.executeInDocker(code, lang, input);
    } else {
      return this.executeLocally(code, lang, input);
    }
  }

  private static async executeInDocker(
    code: string,
    lang: string,
    input: string
  ): Promise<ExecutionResult> {
    const codeB64 = Buffer.from(code).toString('base64');
    let runCmd = '';

    switch (lang) {
      case 'c':
        runCmd = 'echo $CODE_B64 | base64 -d > main.c && gcc -O2 -Wall main.c -o main && ./main';
        break;
      case 'cpp':
        runCmd = 'echo $CODE_B64 | base64 -d > main.cpp && g++ -std=c++17 -O0 -Wall main.cpp -o main && ./main';
        break;
      case 'python':
        runCmd = 'echo $CODE_B64 | base64 -d > main.py && python3 -u main.py';
        break;
      case 'java': {
        const className = getJavaClassName(code);
        runCmd = `echo $CODE_B64 | base64 -d > ${className}.java && javac ${className}.java && java ${className}`;
        break;
      }
      case 'javascript':
      case 'node':
        runCmd = 'echo $CODE_B64 | base64 -d > main.js && node main.js';
        break;
      case 'typescript':
        runCmd = 'echo $CODE_B64 | base64 -d > main.ts && npx ts-node --transpile-only main.ts';
        break;
      case 'csharp': {
        const projB64 = Buffer.from(CS_PROJ_CONTENT).toString('base64');
        runCmd = `echo ${projB64} | base64 -d > main.csproj && echo $CODE_B64 | base64 -d > Program.cs && dotnet restore && dotnet run --no-restore --configuration Release`;
        break;
      }
      case 'go':
        runCmd = 'echo $CODE_B64 | base64 -d > main.go && go run main.go';
        break;
      case 'php': {
        let phpCode = code;
        if (!phpCode.trim().startsWith('<?php')) {
          phpCode = '<?php\n' + phpCode;
        }
        const reqs = [...phpCode.matchAll(/\/\/\s*composer\s+require\s+([a-zA-Z0-9_\-\/]+)/gi)].map(m => m[1]);
        if (reqs.length > 0 && !phpCode.includes('vendor/autoload.php')) {
          phpCode = phpCode.replace(/<\?php/i, '<?php\nrequire_once __DIR__ . "/vendor/autoload.php";\n');
        }
        const inlineB64 = Buffer.from(phpCode).toString('base64');
        if (reqs.length > 0) {
          runCmd = `echo ${inlineB64} | base64 -d > main.php && composer require ${reqs.join(' ')} --quiet && php main.php`;
        } else {
          runCmd = `echo ${inlineB64} | base64 -d > main.php && php main.php`;
        }
        break;
      }
      case 'rust':
        runCmd = 'echo $CODE_B64 | base64 -d > main.rs && rustc main.rs -o main && ./main';
        break;
      case 'kotlin':
        runCmd = 'echo $CODE_B64 | base64 -d > main.kt && kotlinc main.kt -d . && kotlin MainKt';
        break;
      case 'lua':
        runCmd = 'echo $CODE_B64 | base64 -d > main.lua && lua main.lua';
        break;
      case 'bash':
      case 'sh':
      case 'shell':
        runCmd = 'echo $CODE_B64 | base64 -d > main.sh && bash main.sh';
        break;
      case 'ruby':
        runCmd = 'echo $CODE_B64 | base64 -d > main.rb && ruby main.rb';
        break;
      case 'dart':
        runCmd = 'echo $CODE_B64 | base64 -d > main.dart && dart run main.dart';
        break;
      case 'perl':
        runCmd = 'echo $CODE_B64 | base64 -d > main.pl && perl main.pl';
        break;
      case 'swift':
        runCmd = 'echo $CODE_B64 | base64 -d > main.swift && swift main.swift';
        break;
      case 'scala':
        runCmd = 'echo $CODE_B64 | base64 -d > main.scala && (scalac -d . main.scala && scala -cp . Main || scala -nc main.scala)';
        break;
      case 'zig':
        runCmd = 'echo $CODE_B64 | base64 -d > main.zig && zig run main.zig';
        break;
      case 'nim':
        runCmd = 'echo $CODE_B64 | base64 -d > main.nim && nim compile --run --hints:off main.nim';
        break;
      case 'crystal':
        runCmd = 'echo $CODE_B64 | base64 -d > main.cr && crystal run main.cr';
        break;
      case 'groovy':
        runCmd = 'echo $CODE_B64 | base64 -d > main.groovy && groovy main.groovy';
        break;
      case 'racket':
        runCmd = 'echo $CODE_B64 | base64 -d > main.rkt && racket main.rkt';
        break;
      case 'elixir':
        runCmd = 'echo $CODE_B64 | base64 -d > main.exs && elixir main.exs';
        break;
      case 'erlang':
        runCmd = 'echo $CODE_B64 | base64 -d > main.erl && escript main.erl';
        break;
      case 'deno':
        runCmd = 'echo $CODE_B64 | base64 -d > main.ts && deno run main.ts';
        break;
      case 'bun':
        runCmd = 'echo $CODE_B64 | base64 -d > main.ts && bun run main.ts';
        break;
      case 'tcl':
        runCmd = 'echo $CODE_B64 | base64 -d > main.tcl && tclsh main.tcl';
        break;
      case 'awk':
        runCmd = 'echo $CODE_B64 | base64 -d > main.awk && awk -f main.awk';
        break;
      case 'fortran':
        runCmd = 'echo $CODE_B64 | base64 -d > main.f90 && gfortran main.f90 -o main.out && ./main.out';
        break;
      case 'nasm':
        runCmd = 'echo $CODE_B64 | base64 -d > main.asm && nasm -f elf64 main.asm -o main.o && ld main.o -o main.out && ./main.out';
        break;
      case 'prolog':
        runCmd = 'echo $CODE_B64 | base64 -d > main.pl && swipl -q -f main.pl -g main -t halt';
        break;
      case 'd':
        runCmd = 'echo $CODE_B64 | base64 -d > main.d && ldc2 main.d -of=main.out && ./main.out';
        break;
      case 'gleam':
        runCmd = 'gleam new app --skip-git >/dev/null 2>&1 && echo $CODE_B64 | base64 -d > app/src/app.gleam && cd app && gleam run --target javascript';
        break;
      case 'vala':
        runCmd = 'echo $CODE_B64 | base64 -d > main.vala && valac main.vala -o main.out && ./main.out';
        break;
      case 'cobol':
        runCmd = 'echo $CODE_B64 | base64 -d > main.cob && cobc -x -free main.cob -o main.out && ./main.out';
        break;
      case 'guile':
        runCmd = 'echo $CODE_B64 | base64 -d > main.scm && guile --no-auto-compile main.scm';
        break;
      case 'lisp':
        runCmd = 'echo $CODE_B64 | base64 -d > main.lisp && sbcl --script main.lisp';
        break;
      case 'forth':
        runCmd = 'echo $CODE_B64 | base64 -d > main.fs && gforth main.fs -e bye';
        break;
      case 'powershell':
        runCmd = 'echo $CODE_B64 | base64 -d > script.ps1 && pwsh -NoProfile -NonInteractive -File script.ps1';
        break;
      case 'zsh':
        runCmd = 'echo $CODE_B64 | base64 -d > script.zsh && zsh script.zsh';
        break;
      case 'fish':
        runCmd = 'echo $CODE_B64 | base64 -d > script.fish && fish script.fish';
        break;
      case 'octave':
        runCmd = 'echo $CODE_B64 | base64 -d > main.m && octave --no-gui --quiet main.m';
        break;
      case 'html':
        runCmd = 'echo $CODE_B64 | base64 -d > index.html && cat index.html';
        break;
      default:
        return { stdout: '', stderr: `Unsupported language in Docker: ${lang}` };
    }

    const imageName = process.env.DOCKER_IMAGE || 'compiler-runner';
    const result = await executeProcess(
      'docker',
      [
        'run',
        '--rm',
        '-i',
        '--net=none',
        '--memory=256m',
        '--cpus=0.5',
        '-e', `CODE_B64=${codeB64}`,
        imageName,
        'sh',
        '-c',
        runCmd
      ],
      os.tmpdir(),
      input,
      30000
    );

    if (result.timedOut) {
      return { stdout: '', stderr: '⏱  Execution Timed Out (30s)' };
    }

    return { stdout: result.stdout, stderr: result.stderr };
  }

  private static async executeLocally(
    code: string,
    lang: string,
    input: string
  ): Promise<ExecutionResult> {
    const id = crypto.randomUUID();
    const runDir = path.join(RUNS_DIR, id);
    if (!fs.existsSync(runDir)) {
      fs.mkdirSync(runDir, { recursive: true });
    }

    try {
      const execExt = process.platform === 'win32' ? '.exe' : '';
      const binaryPath = path.join(runDir, 'main' + execExt);

      switch (lang) {
        case 'c': {
          const srcPath = path.join(runDir, 'main.c');
          fs.writeFileSync(srcPath, injectStdoutUnbuffering(code, 'c'));

          const compile = await executeProcess('gcc', ['-std=c11', '-O2', '-Wall', '-o', binaryPath, 'main.c'], runDir, '', 15000);
          if (compile.code !== 0) {
            return { stdout: '', stderr: compile.stderr || compile.stdout };
          }

          const run = await executeProcess(binaryPath, [], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'cpp': {
          const srcPath = path.join(runDir, 'main.cpp');
          fs.writeFileSync(srcPath, injectStdoutUnbuffering(code, 'cpp'));

          const compile = await executeProcess('g++', ['-std=c++17', '-O0', '-Wall', '-o', binaryPath, 'main.cpp'], runDir, '', 20000);
          if (compile.code !== 0) {
            return { stdout: '', stderr: compile.stderr || compile.stdout };
          }

          const run = await executeProcess(binaryPath, [], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'python': {
          const srcPath = path.join(runDir, 'main.py');
          fs.writeFileSync(srcPath, code);
          const pyCmd = getPythonCmd();

          const run = await executeProcess(pyCmd, ['-u', 'main.py'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'java': {
          const className = getJavaClassName(code);
          const srcPath = path.join(runDir, `${className}.java`);
          fs.writeFileSync(srcPath, code);

          const compile = await executeProcess('javac', [`${className}.java`], runDir, '', 20000);
          if (compile.code !== 0) {
            return { stdout: '', stderr: compile.stderr || compile.stdout };
          }

          const run = await executeProcess('java', [className], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'javascript':
        case 'node': {
          const srcPath = path.join(runDir, 'main.js');
          fs.writeFileSync(srcPath, code);

          const run = await executeProcess('node', ['main.js'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'typescript': {
          // Strip conflicting 'declare var' for globals TypeScript already declares (TS 4.4+ includes console, etc.)
          const builtinGlobals = ['require', 'process', 'console', 'module', '__dirname', '__filename', 'Buffer', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'];
          const cleanCode = code.split('\n').filter(line => {
            const trimmed = line.trim();
            return !builtinGlobals.some(g => trimmed === `declare var ${g}: any;` || trimmed === `declare var ${g}: any`);
          }).join('\n');

          const srcPath = path.join(runDir, 'main.ts');
          fs.writeFileSync(srcPath, cleanCode);
          const localTsc = path.resolve(__dirname, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');
          // Write tsconfig in runDir so tsc doesn't conflict with files on commandline
          const nodeTypesPath = path.resolve(__dirname, '..', '..', 'node_modules', '@types');
          const tscfg = JSON.stringify({
            compilerOptions: {
              target: 'ES2020',
              module: 'commonjs',
              strict: false,
              esModuleInterop: true,
              skipLibCheck: true,
              outDir: '.',
              noEmitOnError: false,
              typeRoots: [nodeTypesPath],
              types: ['node']
            },
            files: ['main.ts']
          });
          fs.writeFileSync(path.join(runDir, 'tsconfig.json'), tscfg);

          const compile = await executeProcess('node', [localTsc, '--project', path.join(runDir, 'tsconfig.json')], runDir, '', 20000);
          if (compile.code !== 0) {
            if (!fs.existsSync(path.join(runDir, 'main.js'))) {
              return { stdout: '', stderr: compile.stderr || compile.stdout };
            }
          }

          const run = await executeProcess('node', ['main.js'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'csharp': {
          const csprojPath = path.join(runDir, 'main.csproj');
          fs.writeFileSync(csprojPath, CS_PROJ_CONTENT);
          const programPath = path.join(runDir, 'Program.cs');
          fs.writeFileSync(programPath, code);

          const compile = await executeProcess('dotnet', ['build', 'main.csproj', '-c', 'Release', '--nologo', '-v', 'q'], runDir, '', 45000);
          if (compile.code !== 0) {
            return { stdout: '', stderr: compile.stderr || compile.stdout };
          }

          const dllPath = path.join(runDir, 'bin', 'Release', 'net8.0', 'main.dll');
          const run = await executeProcess('dotnet', [dllPath], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'go': {
          const srcPath = path.join(runDir, 'main.go');
          fs.writeFileSync(srcPath, code);

          const run = await executeProcess('go', ['run', 'main.go'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'php': {
          const srcPath = path.join(runDir, 'main.php');
          let phpCode = code;
          if (!phpCode.trim().startsWith('<?php')) {
            phpCode = '<?php\n' + phpCode;
          }
          
          const composerRequires = [...phpCode.matchAll(/\/\/\s*composer\s+require\s+([a-zA-Z0-9_\-\/]+)/gi)].map(m => m[1] as string);
          if (composerRequires.length > 0 && !phpCode.includes('vendor/autoload.php')) {
            phpCode = phpCode.replace(/<\?php/i, '<?php\nrequire_once __DIR__ . "/vendor/autoload.php";\n');
          }
          
          fs.writeFileSync(srcPath, phpCode);

          if (composerRequires.length > 0) {
            const comp = await executeProcess('composer', ['require', ...composerRequires, '--quiet'], runDir, '', 30000);
            if (comp.code !== 0) {
              return { stdout: '', stderr: comp.stderr || comp.stdout };
            }
          }

          const run = await executeProcess('php', ['main.php'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'rust': {
          const srcPath = path.join(runDir, 'main.rs');
          fs.writeFileSync(srcPath, code);

          const rustArgs = process.platform === 'win32'
            ? ['main.rs', '--target', 'x86_64-pc-windows-gnu', '-o', binaryPath]
            : ['main.rs', '-o', binaryPath];

          const compile = await executeProcess('rustc', rustArgs, runDir, '', 25000);
          if (compile.code !== 0) {
            return { stdout: '', stderr: compile.stderr || compile.stdout };
          }

          const run = await executeProcess(binaryPath, [], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'kotlin': {
          const srcPath = path.join(runDir, 'main.kt');
          fs.writeFileSync(srcPath, code);
          const classesDir = path.join(runDir, 'classes');
          fs.mkdirSync(classesDir, { recursive: true, mode: 0o777 });

          const compile = await executeProcess('kotlinc', ['main.kt', '-J-Xmx384m', '-J-XX:+TieredCompilation', '-J-XX:TieredStopAtLevel=1', '-d', classesDir], runDir, '', 45000);
          if (compile.code !== 0) {
            return { stdout: '', stderr: compile.stderr || compile.stdout };
          }

          const run = await executeProcess('kotlin', ['-J-Xmx256m', '-cp', classesDir, 'MainKt'], runDir, input, 20000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (20s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'lua': {
          const srcPath = path.join(runDir, 'main.lua');
          fs.writeFileSync(srcPath, code);
          const luaCmd = compilerExists('lua') ? 'lua' : (compilerExists('lua5.4') ? 'lua5.4' : 'lua');

          const run = await executeProcess(luaCmd, ['main.lua'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'bash':
        case 'sh':
        case 'shell': {
          const srcPath = path.join(runDir, 'main.sh');
          fs.writeFileSync(srcPath, code);
          const bashCmd = compilerExists('bash') ? 'bash' : 'sh';

          const run = await executeProcess(bashCmd, ['main.sh'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'ruby': {
          const srcPath = path.join(runDir, 'main.rb');
          fs.writeFileSync(srcPath, code);

          const run = await executeProcess('ruby', ['main.rb'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'dart': {
          const srcPath = path.join(runDir, 'main.dart');
          fs.writeFileSync(srcPath, code);

          const run = await executeProcess('dart', ['run', 'main.dart'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'perl': {
          const srcPath = path.join(runDir, 'main.pl');
          fs.writeFileSync(srcPath, code);

          const run = await executeProcess('perl', ['main.pl'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'swift': {
          const srcPath = path.join(runDir, 'main.swift');
          fs.writeFileSync(srcPath, code);

          const run = await executeProcess('swift', ['main.swift'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'scala': {
          const srcPath = path.join(runDir, 'main.scala');
          fs.writeFileSync(srcPath, code);

          const run = await executeProcess('scala', ['-nc', '-J-Xmx384m', '-J-XX:+TieredCompilation', '-J-XX:TieredStopAtLevel=1', 'main.scala'], runDir, input, 45000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (45s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'zig': {
          const srcPath = path.join(runDir, 'main.zig');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('zig', ['run', 'main.zig'], runDir, input, 45000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (45s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'nim': {
          const srcPath = path.join(runDir, 'main.nim');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('nim', ['compile', '--run', '--hints:off', 'main.nim'], runDir, input, 30000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (30s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'crystal': {
          const srcPath = path.join(runDir, 'main.cr');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('crystal', ['run', 'main.cr'], runDir, input, 45000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (45s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'groovy': {
          const srcPath = path.join(runDir, 'main.groovy');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('groovy', ['main.groovy'], runDir, input, 20000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (20s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'racket': {
          const srcPath = path.join(runDir, 'main.rkt');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('racket', ['main.rkt'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'elixir': {
          const srcPath = path.join(runDir, 'main.exs');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('elixir', ['main.exs'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'erlang': {
          const srcPath = path.join(runDir, 'main.erl');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('escript', ['main.erl'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'deno': {
          const srcPath = path.join(runDir, 'main.ts');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('deno', ['run', 'main.ts'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'bun': {
          const srcPath = path.join(runDir, 'main.ts');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('bun', ['run', 'main.ts'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'tcl': {
          const srcPath = path.join(runDir, 'main.tcl');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('tclsh', ['main.tcl'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'awk': {
          const srcPath = path.join(runDir, 'main.awk');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('awk', ['-f', 'main.awk'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'fortran': {
          const srcPath = path.join(runDir, 'main.f90');
          const outPath = path.join(runDir, 'main.out');
          fs.writeFileSync(srcPath, code);
          const comp = await executeProcess('gfortran', [srcPath, '-o', outPath], runDir, '', 15000);
          if (comp.timedOut) return { stdout: '', stderr: '⏱  Compilation Timed Out (15s)' };
          if (comp.code !== 0) return { stdout: comp.stdout, stderr: comp.stderr };
          const run = await executeProcess(outPath, [], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'nasm': {
          const srcPath = path.join(runDir, 'main.asm');
          const objPath = path.join(runDir, 'main.o');
          const outPath = path.join(runDir, 'main.out');
          fs.writeFileSync(srcPath, code);
          const asm = await executeProcess('nasm', ['-f', 'elf64', srcPath, '-o', objPath], runDir, '', 15000);
          if (asm.timedOut) return { stdout: '', stderr: '⏱  Assembly Timed Out (15s)' };
          if (asm.code !== 0) return { stdout: asm.stdout, stderr: asm.stderr };
          const link = await executeProcess('ld', [objPath, '-o', outPath], runDir, '', 15000);
          if (link.code !== 0) return { stdout: link.stdout, stderr: link.stderr };
          const run = await executeProcess(outPath, [], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'prolog': {
          const srcPath = path.join(runDir, 'main.pl');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('swipl', ['-q', '-f', 'main.pl', '-g', 'main', '-t', 'halt'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'd': {
          const srcPath = path.join(runDir, 'main.d');
          const outPath = path.join(runDir, 'main.out');
          fs.writeFileSync(srcPath, code);
          const comp = await executeProcess('ldc2', [srcPath, `-of=${outPath}`], runDir, '', 15000);
          if (comp.timedOut) return { stdout: '', stderr: '⏱  Compilation Timed Out (15s)' };
          if (comp.code !== 0) return { stdout: comp.stdout, stderr: comp.stderr };
          const run = await executeProcess(outPath, [], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'gleam': {
          const run = await executeProcess('sh', ['-c', 'gleam new app --skip-git >/dev/null 2>&1 && cat > app/src/app.gleam && cd app && gleam run --target javascript'], runDir, code, 30000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (30s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'vala': {
          const srcPath = path.join(runDir, 'main.vala');
          const outPath = path.join(runDir, 'main.out');
          fs.writeFileSync(srcPath, code);
          const comp = await executeProcess('valac', [srcPath, '-o', outPath], runDir, '', 15000);
          if (comp.timedOut) return { stdout: '', stderr: '⏱  Compilation Timed Out (15s)' };
          if (comp.code !== 0) return { stdout: comp.stdout, stderr: comp.stderr };
          const run = await executeProcess(outPath, [], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'cobol': {
          const srcPath = path.join(runDir, 'main.cob');
          const outPath = path.join(runDir, 'main.out');
          fs.writeFileSync(srcPath, code);
          const comp = await executeProcess('cobc', ['-x', '-free', srcPath, '-o', outPath], runDir, '', 15000);
          if (comp.timedOut) return { stdout: '', stderr: '⏱  Compilation Timed Out (15s)' };
          if (comp.code !== 0) return { stdout: comp.stdout, stderr: comp.stderr };
          const run = await executeProcess(outPath, [], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'guile': {
          const srcPath = path.join(runDir, 'main.scm');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('guile', ['--no-auto-compile', 'main.scm'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'lisp': {
          const srcPath = path.join(runDir, 'main.lisp');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('sbcl', ['--script', 'main.lisp'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'forth': {
          const srcPath = path.join(runDir, 'main.fs');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('gforth', ['main.fs', '-e', 'bye'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'powershell': {
          const srcPath = path.join(runDir, 'script.ps1');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('pwsh', ['-NoProfile', '-NonInteractive', '-File', 'script.ps1'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'zsh': {
          const srcPath = path.join(runDir, 'script.zsh');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('zsh', ['script.zsh'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'fish': {
          const srcPath = path.join(runDir, 'script.fish');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('fish', ['script.fish'], runDir, input, 15000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (15s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'octave': {
          const srcPath = path.join(runDir, 'main.m');
          fs.writeFileSync(srcPath, code);
          const run = await executeProcess('octave', ['--no-gui', '--quiet', 'main.m'], runDir, input, 20000);
          if (run.timedOut) return { stdout: '', stderr: '⏱  Execution Timed Out (20s)' };
          return { stdout: run.stdout, stderr: run.stderr };
        }

        case 'html': {
          return { stdout: code, stderr: '' };
        }

        default:
          return { stdout: '', stderr: `Unsupported language: ${lang}` };
      }
    } finally {
      // Clean up directory
      try {
        fs.rmSync(runDir, { recursive: true, force: true });
      } catch (_) { }
    }
  }
}
