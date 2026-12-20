import { WebSocket } from 'ws';
import { spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import os from 'os';
import {
  BASE_ENV,
  checkDockerAvailable,
  getPythonCmd,
  getJavaClassName,
  injectStdoutUnbuffering,
  CS_PROJ_CONTENT,
  resolveCmd,
  getTsNodeCmd,
  TS_CONFIG_CONTENT,
  compilerExists,
} from './runnerHelper';

const RUNS_DIR = path.resolve(__dirname, '..', '..', 'bin', 'runs');

export function handleWsConnection(ws: WebSocket) {
  let child: ChildProcess | null = null;
  let runDir = '';
  let timeoutId: NodeJS.Timeout | null = null;
  let stdinQueue: string[] = [];

  const send = (type: string, data: any) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type, data }));
    }
  };

  const cleanup = () => {
    if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
    if (child) {
      try { child.kill('SIGKILL'); } catch (_) { }
      child = null;
    }
    stdinQueue = [];
    if (runDir && fs.existsSync(runDir)) {
      const d = runDir;
      runDir = '';
      setTimeout(() => {
        try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {
          setTimeout(() => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (__) { } }, 1200);
        }
      }, 250);
    }
  };

  const writeStdin = (data: string) => {
    if (child?.stdin?.writable) {
      child.stdin.write(data);
    } else {
      stdinQueue.push(data);
    }
  };

  const flushStdinQueue = () => {
    if (!child?.stdin?.writable) return;
    while (stdinQueue.length > 0) {
      child.stdin.write(stdinQueue.shift()!);
    }
  };

  // Send a friendly "not installed" message and exit
  const notInstalled = (lang: string, hint: string) => {
    send('stderr', `\r\n\x1b[31m${lang} is not installed on this server.\x1b[0m\r\n`);
    send('stderr', `\x1b[33mTo install: ${hint}\x1b[0m\r\n`);
    send('exit', 1);
    cleanup();
  };

  const startProcess = (command: string, args: string[], cwd: string) => {
    try {
      const resolved = resolveCmd(command);
      const useShell = process.platform === 'win32' && (resolved.endsWith('.cmd') || resolved.endsWith('.bat'));
      child = spawn(resolved, args, { cwd, env: BASE_ENV, shell: useShell });

      flushStdinQueue();

      child.stdout?.on('data', (d) => send('stdout', d.toString()));
      child.stderr?.on('data', (d) => send('stderr', d.toString()));

      child.on('close', (code) => {
        send('exit', code ?? 0);
        cleanup();
      });

      child.on('error', (err) => {
        send('stderr', `Failed to start: ${err.message}\r\n`);
        send('exit', 1);
        cleanup();
      });

      timeoutId = setTimeout(() => {
        if (child) {
          send('stderr', '\r\nExecution timed out (60 seconds)\r\n');
          cleanup();
        }
      }, 60_000);

    } catch (err: any) {
      send('stderr', `Process spawn failed: ${err.message}\r\n`);
      send('exit', 1);
      cleanup();
    }
  };

  const compile = (compiler: string, args: string[], cwd: string, onSuccess: () => void) => {
    try {
      const resolved = resolveCmd(compiler);
      const useShell = process.platform === 'win32' && (resolved.endsWith('.cmd') || resolved.endsWith('.bat'));
      const compChild = spawn(resolved, args, { cwd, env: BASE_ENV, shell: useShell });

      let output = '';
      compChild.stdout?.on('data', (d) => (output += d.toString()));
      compChild.stderr?.on('data', (d) => (output += d.toString()));

      compChild.on('close', (code) => {
        if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
        if (code !== 0) {
          send('stderr', output.replace(/\n/g, '\r\n'));
          send('exit', code ?? 1);
          cleanup();
        } else {
          onSuccess();
        }
      });

      compChild.on('error', (err) => {
        if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
        send('stderr', `Compiler failed: ${err.message}\r\n`);
        send('exit', 1);
        cleanup();
      });

      timeoutId = setTimeout(() => {
        try { compChild.kill('SIGKILL'); } catch (_) { }
        send('stderr', '\r\nCompilation timed out (60 seconds)\r\n');
        cleanup();
      }, 60_000);

    } catch (err: any) {
      send('stderr', `Compiler spawn failed: ${err.message}\r\n`);
      send('exit', 1);
      cleanup();
    }
  };

  // ── Message handler ────────────────────────────────────────────────────────
  ws.on('message', async (message: string) => {
    try {
      const payload = JSON.parse(message);

      // ── RUN ─────────────────────────────────────────────────────────────────
      if (payload.type === 'run') {
        cleanup();

        const { language, code } = payload;
        const lang = (language as string).toLowerCase();
        const isDocker = checkDockerAvailable();

        if (isDocker) {
          // ── Docker path ─────────────────────────────────────────────────────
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
              runCmd = `echo ${projB64} | base64 -d > main.csproj && echo $CODE_B64 | base64 -d > Program.cs && dotnet build main.csproj -c Release --nologo -v q && dotnet ./bin/Release/net8.0/main.dll`;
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
              const phpReqs = [...phpCode.matchAll(/\/\/\s*composer\s+require\s+([a-zA-Z0-9_\-\/]+)/gi)].map(m => m[1]);
              if (phpReqs.length > 0 && !phpCode.includes('vendor/autoload.php')) {
                phpCode = phpCode.replace(/<\?php/i, '<?php\nrequire_once __DIR__ . "/vendor/autoload.php";\n');
              }
              const inlineB64 = Buffer.from(phpCode).toString('base64');
              if (phpReqs.length > 0) {
                runCmd = `echo ${inlineB64} | base64 -d > main.php && composer require ${phpReqs.join(' ')} --quiet && php main.php`;
              } else {
                runCmd = `echo ${inlineB64} | base64 -d > main.php && php main.php`;
              }
              break;
            }
            case 'rust':
              runCmd = 'echo $CODE_B64 | base64 -d > main.rs && rustc main.rs -o main && ./main';
              break;
            case 'kotlin':
              runCmd = 'mkdir -p classes && echo $CODE_B64 | base64 -d > main.kt && kotlinc main.kt -J-Xmx384m -J-XX:+TieredCompilation -J-XX:TieredStopAtLevel=1 -d classes && kotlin -J-Xmx256m -cp classes MainKt';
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
            case 'r':
              runCmd = 'echo $CODE_B64 | base64 -d > main.R && Rscript main.R';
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
            case 'julia':
              runCmd = 'echo $CODE_B64 | base64 -d > main.jl && julia main.jl';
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
              send('stderr', `Unsupported language: ${language}\r\n`);
              send('exit', 1);
              return;
          }

          const imageName = process.env.DOCKER_IMAGE || 'compiler-runner';
          startProcess('docker', [
            'run', '--rm', '-i', '--net=none',
            '--memory=256m', '--cpus=0.5',
            '-e', `CODE_B64=${codeB64}`,
            imageName, 'sh', '-c', runCmd
          ], os.tmpdir());
          return;
        }

        // ── Native host path ─────────────────────────────────────────────────
        const id = crypto.randomUUID();
        runDir = path.join(RUNS_DIR, id);
        fs.mkdirSync(runDir, { recursive: true });

        const execExt = process.platform === 'win32' ? '.exe' : '';
        const binaryPath = path.join(runDir, 'main' + execExt);

        switch (lang) {
          // ── C ───────────────────────────────────────────────────────────────
          case 'c': {
            if (!compilerExists('gcc')) { notInstalled('GCC (C compiler)', 'Install Dev-C++ or MinGW'); return; }
            const src = path.join(runDir, 'main.c');
            fs.writeFileSync(src, injectStdoutUnbuffering(code, 'c'));
            compile('gcc', ['-std=c11', '-O2', '-Wall', '-o', binaryPath, 'main.c'], runDir, () => {
              startProcess(binaryPath, [], runDir);
            });
            break;
          }

          // ── C++ ─────────────────────────────────────────────────────────────
          case 'cpp': {
            if (!compilerExists('g++')) { notInstalled('G++ (C++ compiler)', 'Install Dev-C++ or MinGW'); return; }
            const src = path.join(runDir, 'main.cpp');
            fs.writeFileSync(src, injectStdoutUnbuffering(code, 'cpp'));
            compile('g++', ['-std=c++17', '-O0', '-Wall', '-o', binaryPath, 'main.cpp'], runDir, () => {
              startProcess(binaryPath, [], runDir);
            });
            break;
          }

          // ── Python ──────────────────────────────────────────────────────────
          case 'python': {
            const pyCmd = getPythonCmd();
            if (!compilerExists(pyCmd)) { notInstalled('Python', 'Download from https://python.org'); return; }
            const src = path.join(runDir, 'main.py');
            fs.writeFileSync(src, code);
            startProcess(pyCmd, ['-u', 'main.py'], runDir);
            break;
          }

          // ── Java ────────────────────────────────────────────────────────────
          case 'java': {
            if (!compilerExists('javac')) { notInstalled('Java JDK', 'Download from https://adoptium.net'); return; }
            const className = getJavaClassName(code);
            const src = path.join(runDir, `${className}.java`);
            fs.writeFileSync(src, code);
            compile('javac', [`${className}.java`], runDir, () => {
              startProcess('java', ['-cp', runDir, className], runDir);
            });
            break;
          }

          // ── JavaScript ──────────────────────────────────────────────────────
          case 'javascript':
          case 'node': {
            const src = path.join(runDir, 'main.js');
            fs.writeFileSync(src, code);
            startProcess('node', ['main.js'], runDir);
            break;
          }

          // ── TypeScript ──────────────────────────────────────────────────────
          case 'typescript': {
            // Strip conflicting 'declare var' for globals TypeScript already declares (TS 4.4+ includes console, etc.)
            const builtinGlobals = ['require', 'process', 'console', 'module', '__dirname', '__filename', 'Buffer', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'];
            const cleanCode = code.split('\n').filter((line: string) => {
              const trimmed = line.trim();
              return !builtinGlobals.some(g => trimmed === `declare var ${g}: any;` || trimmed === `declare var ${g}: any`);
            }).join('\n');
            const src = path.join(runDir, 'main.ts');
            fs.writeFileSync(src, cleanCode);
            const localTsc = path.resolve(__dirname, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');
            // Write tsconfig in runDir so tsc doesn't conflict with files on commandline
            const tscfg = JSON.stringify({
              compilerOptions: {
                target: 'ES2020',
                module: 'commonjs',
                strict: false,
                esModuleInterop: true,
                skipLibCheck: true,
                outDir: '.',
                noEmitOnError: false,
                types: [],
                typeRoots: []
              },
              files: ['main.ts']
            });
            fs.writeFileSync(path.join(runDir, 'tsconfig.json'), tscfg);
            compile('node', [localTsc, '--project', path.join(runDir, 'tsconfig.json')], runDir, () => {
              startProcess('node', ['main.js'], runDir);
            });
            break;
          }

          // ── C# ──────────────────────────────────────────────────────────────
          case 'csharp': {
            if (!compilerExists('dotnet')) { notInstalled('.NET SDK', 'Download from https://dotnet.microsoft.com/download'); return; }
            const csprojPath = path.join(runDir, 'main.csproj');
            fs.writeFileSync(csprojPath, CS_PROJ_CONTENT);
            const programPath = path.join(runDir, 'Program.cs');
            fs.writeFileSync(programPath, code);
            compile('dotnet', ['build', 'main.csproj', '-c', 'Release', '--nologo', '-v', 'q'], runDir, () => {
              const dllPath = path.join(runDir, 'bin', 'Release', 'net8.0', 'main.dll');
              startProcess('dotnet', [dllPath], runDir);
            });
            break;
          }

          // ── Go ──────────────────────────────────────────────────────────────
          case 'go': {
            if (!compilerExists('go')) { notInstalled('Go', 'Download from https://go.dev/dl/'); return; }
            const src = path.join(runDir, 'main.go');
            fs.writeFileSync(src, code);
            startProcess('go', ['run', 'main.go'], runDir);
            break;
          }

          // ── PHP ─────────────────────────────────────────────────────────────
          case 'php': {
            if (!compilerExists('php')) { notInstalled('PHP', 'Download from https://www.php.net/downloads'); return; }
            const src = path.join(runDir, 'main.php');
            let phpCode = code;
            if (!phpCode.trim().startsWith('<?php')) {
              phpCode = '<?php\n' + phpCode;
            }
            
            const composerRequires = [...phpCode.matchAll(/\/\/\s*composer\s+require\s+([a-zA-Z0-9_\-\/]+)/gi)].map(m => m[1]);
            if (composerRequires.length > 0 && !phpCode.includes('vendor/autoload.php')) {
              phpCode = phpCode.replace(/<\?php/i, '<?php\nrequire_once __DIR__ . "/vendor/autoload.php";\n');
            }
            
            fs.writeFileSync(src, phpCode);

            if (composerRequires.length > 0) {
              if (!compilerExists('composer')) { notInstalled('Composer', 'Install Composer from https://getcomposer.org/'); return; }
              compile('composer', ['require', ...composerRequires, '--quiet'], runDir, () => {
                startProcess('php', ['main.php'], runDir);
              });
            } else {
              startProcess('php', ['main.php'], runDir);
            }
            break;
          }

          // ── Rust ────────────────────────────────────────────────────────────
          case 'rust': {
            if (!compilerExists('rustc')) { notInstalled('Rust', 'Install from https://rustup.rs/'); return; }
            const src = path.join(runDir, 'main.rs');
            fs.writeFileSync(src, code);
            const rustArgs = process.platform === 'win32'
              ? ['main.rs', '--target', 'x86_64-pc-windows-gnu', '-o', binaryPath]
              : ['main.rs', '-o', binaryPath];
            compile('rustc', rustArgs, runDir, () => {
              startProcess(binaryPath, [], runDir);
            });
            break;
          }

          // ── Kotlin ──────────────────────────────────────────────────────────
          case 'kotlin': {
            if (!compilerExists('kotlinc')) { notInstalled('Kotlin Compiler', 'Install Kotlin from https://kotlinlang.org/'); return; }
            const src = path.join(runDir, 'main.kt');
            fs.writeFileSync(src, code);
            const classesDir = path.join(runDir, 'classes');
            fs.mkdirSync(classesDir, { recursive: true, mode: 0o777 });
            compile('kotlinc', ['main.kt', '-J-Xmx384m', '-J-XX:+TieredCompilation', '-J-XX:TieredStopAtLevel=1', '-d', classesDir], runDir, () => {
              startProcess('kotlin', ['-J-Xmx256m', '-cp', classesDir, 'MainKt'], runDir);
            });
            break;
          }

          // ── Lua ─────────────────────────────────────────────────────────────
          case 'lua': {
            const luaCmd = compilerExists('lua') ? 'lua' : (compilerExists('lua5.4') ? 'lua5.4' : 'lua');
            if (!compilerExists(luaCmd)) { notInstalled('Lua', 'Download from https://www.lua.org/'); return; }
            const src = path.join(runDir, 'main.lua');
            fs.writeFileSync(src, code);
            startProcess(luaCmd, ['main.lua'], runDir);
            break;
          }

          // ── Bash / Shell ────────────────────────────────────────────────────
          case 'bash':
          case 'sh':
          case 'shell': {
            const bashCmd = compilerExists('bash') ? 'bash' : 'sh';
            if (!compilerExists(bashCmd)) { notInstalled('Bash', 'Bash is not available on this server'); return; }
            const src = path.join(runDir, 'main.sh');
            fs.writeFileSync(src, code);
            startProcess(bashCmd, ['main.sh'], runDir);
            break;
          }

          // ── Ruby ────────────────────────────────────────────────────────────
          case 'ruby': {
            if (!compilerExists('ruby')) { notInstalled('Ruby', 'Download from https://www.ruby-lang.org/'); return; }
            const src = path.join(runDir, 'main.rb');
            fs.writeFileSync(src, code);
            startProcess('ruby', ['main.rb'], runDir);
            break;
          }

          // ── Dart ────────────────────────────────────────────────────────────
          case 'dart': {
            if (!compilerExists('dart')) { notInstalled('Dart SDK', 'Download from https://dart.dev/get-dart'); return; }
            const src = path.join(runDir, 'main.dart');
            fs.writeFileSync(src, code);
            startProcess('dart', ['run', 'main.dart'], runDir);
            break;
          }

          // ── R ───────────────────────────────────────────────────────────────
          case 'r': {
            const rCmd = compilerExists('Rscript') ? 'Rscript' : (compilerExists('R') ? 'R' : 'Rscript');
            if (!compilerExists(rCmd)) { notInstalled('R', 'Download from https://www.r-project.org/'); return; }
            const src = path.join(runDir, 'main.R');
            fs.writeFileSync(src, code);
            startProcess(rCmd, ['main.R'], runDir);
            break;
          }

          // ── Perl ────────────────────────────────────────────────────────────
          case 'perl': {
            if (!compilerExists('perl')) { notInstalled('Perl', 'Download from https://www.perl.org/'); return; }
            const src = path.join(runDir, 'main.pl');
            fs.writeFileSync(src, code);
            startProcess('perl', ['main.pl'], runDir);
            break;
          }

          // ── Swift ───────────────────────────────────────────────────────────
          case 'swift': {
            if (!compilerExists('swift')) { notInstalled('Swift', 'Download from https://swift.org/download/'); return; }
            const src = path.join(runDir, 'main.swift');
            fs.writeFileSync(src, code);
            startProcess('swift', ['main.swift'], runDir);
            break;
          }

          // ── Scala ───────────────────────────────────────────────────────────
          case 'scala': {
            if (!compilerExists('scala')) { notInstalled('Scala', 'Download from https://www.scala-lang.org/'); return; }
            const src = path.join(runDir, 'main.scala');
            fs.writeFileSync(src, code);
            startProcess('scala', ['-nc', '-J-Xmx384m', '-J-XX:+TieredCompilation', '-J-XX:TieredStopAtLevel=1', 'main.scala'], runDir);
            break;
          }

          // ── Julia ───────────────────────────────────────────────────────────
          case 'julia': {
            if (!compilerExists('julia')) { notInstalled('Julia', 'Download from https://julialang.org/downloads/'); return; }
            const src = path.join(runDir, 'main.jl');
            fs.writeFileSync(src, code);
            startProcess('julia', ['main.jl'], runDir);
            break;
          }

          case 'zig': {
            if (!compilerExists('zig')) { notInstalled('Zig', 'Download from https://ziglang.org/download/'); return; }
            const src = path.join(runDir, 'main.zig');
            fs.writeFileSync(src, code);
            startProcess('zig', ['run', 'main.zig'], runDir);
            break;
          }

          case 'nim': {
            if (!compilerExists('nim')) { notInstalled('Nim', 'Install nim'); return; }
            const src = path.join(runDir, 'main.nim');
            fs.writeFileSync(src, code);
            startProcess('nim', ['compile', '--run', '--hints:off', 'main.nim'], runDir);
            break;
          }

          case 'crystal': {
            if (!compilerExists('crystal')) { notInstalled('Crystal', 'Install crystal'); return; }
            const src = path.join(runDir, 'main.cr');
            fs.writeFileSync(src, code);
            startProcess('crystal', ['run', 'main.cr'], runDir);
            break;
          }

          case 'groovy': {
            if (!compilerExists('groovy')) { notInstalled('Groovy', 'Install groovy'); return; }
            const src = path.join(runDir, 'main.groovy');
            fs.writeFileSync(src, code);
            startProcess('groovy', ['main.groovy'], runDir);
            break;
          }

          case 'racket': {
            if (!compilerExists('racket')) { notInstalled('Racket', 'Install racket'); return; }
            const src = path.join(runDir, 'main.rkt');
            fs.writeFileSync(src, code);
            startProcess('racket', ['main.rkt'], runDir);
            break;
          }

          case 'elixir': {
            if (!compilerExists('elixir')) { notInstalled('Elixir', 'Install elixir'); return; }
            const src = path.join(runDir, 'main.exs');
            fs.writeFileSync(src, code);
            startProcess('elixir', ['main.exs'], runDir);
            break;
          }

          case 'erlang': {
            if (!compilerExists('escript')) { notInstalled('Erlang', 'Install erlang'); return; }
            const src = path.join(runDir, 'main.erl');
            fs.writeFileSync(src, code);
            startProcess('escript', ['main.erl'], runDir);
            break;
          }

          case 'deno': {
            if (!compilerExists('deno')) { notInstalled('Deno', 'Install deno'); return; }
            const src = path.join(runDir, 'main.ts');
            fs.writeFileSync(src, code);
            startProcess('deno', ['run', 'main.ts'], runDir);
            break;
          }

          case 'bun': {
            if (!compilerExists('bun')) { notInstalled('Bun', 'Install bun'); return; }
            const src = path.join(runDir, 'main.ts');
            fs.writeFileSync(src, code);
            startProcess('bun', ['run', 'main.ts'], runDir);
            break;
          }

          case 'tcl': {
            if (!compilerExists('tclsh')) { notInstalled('Tcl', 'Install tcl'); return; }
            const src = path.join(runDir, 'main.tcl');
            fs.writeFileSync(src, code);
            startProcess('tclsh', ['main.tcl'], runDir);
            break;
          }

          case 'awk': {
            if (!compilerExists('awk')) { notInstalled('AWK', 'Install gawk'); return; }
            const src = path.join(runDir, 'main.awk');
            fs.writeFileSync(src, code);
            startProcess('awk', ['-f', 'main.awk'], runDir);
            break;
          }

          case 'fortran': {
            if (!compilerExists('gfortran')) { notInstalled('Fortran', 'Install gfortran'); return; }
            const src = path.join(runDir, 'main.f90');
            const out = path.join(runDir, 'main.out');
            fs.writeFileSync(src, code);
            startProcess('sh', ['-c', `gfortran "${src}" -o "${out}" && "${out}"`], runDir);
            break;
          }

          case 'nasm': {
            if (!compilerExists('nasm')) { notInstalled('NASM', 'Install nasm'); return; }
            const src = path.join(runDir, 'main.asm');
            const obj = path.join(runDir, 'main.o');
            const out = path.join(runDir, 'main.out');
            fs.writeFileSync(src, code);
            startProcess('sh', ['-c', `nasm -f elf64 "${src}" -o "${obj}" && ld "${obj}" -o "${out}" && "${out}"`], runDir);
            break;
          }

          case 'prolog': {
            if (!compilerExists('swipl')) { notInstalled('Prolog', 'Install swi-prolog'); return; }
            const src = path.join(runDir, 'main.pl');
            fs.writeFileSync(src, code);
            startProcess('swipl', ['-q', '-f', 'main.pl', '-g', 'main', '-t', 'halt'], runDir);
            break;
          }

          case 'd': {
            if (!compilerExists('ldc2')) { notInstalled('D', 'Install ldc'); return; }
            const src = path.join(runDir, 'main.d');
            const out = path.join(runDir, 'main.out');
            fs.writeFileSync(src, code);
            startProcess('sh', ['-c', `ldc2 "${src}" -of="${out}" && "${out}"`], runDir);
            break;
          }

          case 'gleam': {
            if (!compilerExists('gleam')) { notInstalled('Gleam', 'Install gleam'); return; }
            const src = path.join(runDir, 'app.gleam');
            fs.writeFileSync(src, code);
            startProcess('sh', ['-c', `gleam new app --skip-git >/dev/null 2>&1 && cp "${src}" app/src/app.gleam && cd app && gleam run --target javascript`], runDir);
            break;
          }

          case 'vala': {
            if (!compilerExists('valac')) { notInstalled('Vala', 'Install valac'); return; }
            const src = path.join(runDir, 'main.vala');
            const out = path.join(runDir, 'main.out');
            fs.writeFileSync(src, code);
            startProcess('sh', ['-c', `valac "${src}" -o "${out}" && "${out}"`], runDir);
            break;
          }

          case 'cobol': {
            if (!compilerExists('cobc')) { notInstalled('COBOL', 'Install gnucobol'); return; }
            const src = path.join(runDir, 'main.cob');
            const out = path.join(runDir, 'main.out');
            fs.writeFileSync(src, code);
            startProcess('sh', ['-c', `cobc -x -free "${src}" -o "${out}" && "${out}"`], runDir);
            break;
          }

          case 'guile': {
            if (!compilerExists('guile')) { notInstalled('Scheme (Guile)', 'Install guile-3.0'); return; }
            const src = path.join(runDir, 'main.scm');
            fs.writeFileSync(src, code);
            startProcess('guile', ['--no-auto-compile', 'main.scm'], runDir);
            break;
          }

          case 'lisp': {
            if (!compilerExists('sbcl')) { notInstalled('Common Lisp', 'Install sbcl'); return; }
            const src = path.join(runDir, 'main.lisp');
            fs.writeFileSync(src, code);
            startProcess('sbcl', ['--script', 'main.lisp'], runDir);
            break;
          }

          case 'forth': {
            if (!compilerExists('gforth')) { notInstalled('Forth', 'Install gforth'); return; }
            const src = path.join(runDir, 'main.fs');
            fs.writeFileSync(src, code);
            startProcess('gforth', ['main.fs', '-e', 'bye'], runDir);
            break;
          }

          case 'powershell': {
            if (!compilerExists('pwsh')) { notInstalled('PowerShell', 'Install powershell'); return; }
            const src = path.join(runDir, 'script.ps1');
            fs.writeFileSync(src, code);
            startProcess('pwsh', ['-NoProfile', '-NonInteractive', '-File', 'script.ps1'], runDir);
            break;
          }

          case 'zsh': {
            if (!compilerExists('zsh')) { notInstalled('Zsh', 'Install zsh'); return; }
            const src = path.join(runDir, 'script.zsh');
            fs.writeFileSync(src, code);
            startProcess('zsh', ['script.zsh'], runDir);
            break;
          }

          case 'fish': {
            if (!compilerExists('fish')) { notInstalled('Fish Shell', 'Install fish'); return; }
            const src = path.join(runDir, 'script.fish');
            fs.writeFileSync(src, code);
            startProcess('fish', ['script.fish'], runDir);
            break;
          }

          case 'octave': {
            if (!compilerExists('octave')) { notInstalled('GNU Octave', 'Install octave'); return; }
            const src = path.join(runDir, 'main.m');
            fs.writeFileSync(src, code);
            startProcess('octave', ['--no-gui', '--quiet', 'main.m'], runDir);
            break;
          }

          case 'html': {
            send('stdout', code + '\r\n');
            send('exit', 0);
            cleanup();
            break;
          }

          default:
            send('stderr', `Unsupported language: ${language}\r\n`);
            send('exit', 1);
            cleanup();
        }

        // ── STDIN ──────────────────────────────────────────────────────────────
      } else if (payload.type === 'stdin') {
        writeStdin(payload.data);

        // ── STOP ───────────────────────────────────────────────────────────────
      } else if (payload.type === 'stop') {
        cleanup();
        send('exit', 0);
      }

    } catch (err: any) {
      console.error('WS message error:', err);
      send('stderr', `Error: ${err.message || 'Unknown error'}\r\n`);
      send('exit', 1);
      cleanup();
    }
  });

  ws.on('error', (err) => { console.error('WS error:', err); cleanup(); });
  ws.on('close', cleanup);
}
