"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleWsConnection = handleWsConnection;
const ws_1 = require("ws");
const child_process_1 = require("child_process");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = __importDefault(require("crypto"));
const os_1 = __importDefault(require("os"));
const runnerHelper_1 = require("./runnerHelper");
const RUNS_DIR = path_1.default.resolve(__dirname, '..', '..', 'bin', 'runs');
function handleWsConnection(ws) {
    let child = null;
    let runDir = '';
    let timeoutId = null;
    let stdinQueue = [];
    const send = (type, data) => {
        if (ws.readyState === ws_1.WebSocket.OPEN) {
            ws.send(JSON.stringify({ type, data }));
        }
    };
    const cleanup = () => {
        if (timeoutId) {
            clearTimeout(timeoutId);
            timeoutId = null;
        }
        if (child) {
            try {
                child.kill('SIGKILL');
            }
            catch (_) { }
            child = null;
        }
        stdinQueue = [];
        if (runDir && fs_1.default.existsSync(runDir)) {
            const d = runDir;
            runDir = '';
            setTimeout(() => {
                try {
                    fs_1.default.rmSync(d, { recursive: true, force: true });
                }
                catch (_) {
                    setTimeout(() => { try {
                        fs_1.default.rmSync(d, { recursive: true, force: true });
                    }
                    catch (__) { } }, 1200);
                }
            }, 250);
        }
    };
    const writeStdin = (data) => {
        if (child?.stdin?.writable) {
            child.stdin.write(data);
        }
        else {
            stdinQueue.push(data);
        }
    };
    const flushStdinQueue = () => {
        if (!child?.stdin?.writable)
            return;
        while (stdinQueue.length > 0) {
            child.stdin.write(stdinQueue.shift());
        }
    };
    // Send a friendly "not installed" message and exit
    const notInstalled = (lang, hint) => {
        send('stderr', `\r\n\x1b[31m${lang} is not installed on this server.\x1b[0m\r\n`);
        send('stderr', `\x1b[33mTo install: ${hint}\x1b[0m\r\n`);
        send('exit', 1);
        cleanup();
    };
    const startProcess = (command, args, cwd) => {
        try {
            const resolved = (0, runnerHelper_1.resolveCmd)(command);
            const useShell = process.platform === 'win32' && (resolved.endsWith('.cmd') || resolved.endsWith('.bat'));
            child = (0, child_process_1.spawn)(resolved, args, { cwd, env: runnerHelper_1.BASE_ENV, shell: useShell });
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
            }, 60000);
        }
        catch (err) {
            send('stderr', `Process spawn failed: ${err.message}\r\n`);
            send('exit', 1);
            cleanup();
        }
    };
    const compile = (compiler, args, cwd, onSuccess) => {
        try {
            const resolved = (0, runnerHelper_1.resolveCmd)(compiler);
            const useShell = process.platform === 'win32' && (resolved.endsWith('.cmd') || resolved.endsWith('.bat'));
            const compChild = (0, child_process_1.spawn)(resolved, args, { cwd, env: runnerHelper_1.BASE_ENV, shell: useShell });
            let output = '';
            compChild.stdout?.on('data', (d) => (output += d.toString()));
            compChild.stderr?.on('data', (d) => (output += d.toString()));
            compChild.on('close', (code) => {
                if (timeoutId) {
                    clearTimeout(timeoutId);
                    timeoutId = null;
                }
                if (code !== 0) {
                    send('stderr', output.replace(/\n/g, '\r\n'));
                    send('exit', code ?? 1);
                    cleanup();
                }
                else {
                    onSuccess();
                }
            });
            compChild.on('error', (err) => {
                if (timeoutId) {
                    clearTimeout(timeoutId);
                    timeoutId = null;
                }
                send('stderr', `Compiler failed: ${err.message}\r\n`);
                send('exit', 1);
                cleanup();
            });
            timeoutId = setTimeout(() => {
                try {
                    compChild.kill('SIGKILL');
                }
                catch (_) { }
                send('stderr', '\r\nCompilation timed out (60 seconds)\r\n');
                cleanup();
            }, 60000);
        }
        catch (err) {
            send('stderr', `Compiler spawn failed: ${err.message}\r\n`);
            send('exit', 1);
            cleanup();
        }
    };
    // ── Message handler ────────────────────────────────────────────────────────
    ws.on('message', async (message) => {
        try {
            const payload = JSON.parse(message);
            // ── RUN ─────────────────────────────────────────────────────────────────
            if (payload.type === 'run') {
                cleanup();
                const { language, code } = payload;
                const lang = language.toLowerCase();
                const isDocker = (0, runnerHelper_1.checkDockerAvailable)();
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
                            const className = (0, runnerHelper_1.getJavaClassName)(code);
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
                            const projB64 = Buffer.from(runnerHelper_1.CS_PROJ_CONTENT).toString('base64');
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
                            }
                            else {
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
                    ], os_1.default.tmpdir());
                    return;
                }
                // ── Native host path ─────────────────────────────────────────────────
                const id = crypto_1.default.randomUUID();
                runDir = path_1.default.join(RUNS_DIR, id);
                fs_1.default.mkdirSync(runDir, { recursive: true });
                const execExt = process.platform === 'win32' ? '.exe' : '';
                const binaryPath = path_1.default.join(runDir, 'main' + execExt);
                switch (lang) {
                    // ── C ───────────────────────────────────────────────────────────────
                    case 'c': {
                        if (!(0, runnerHelper_1.compilerExists)('gcc')) {
                            notInstalled('GCC (C compiler)', 'Install Dev-C++ or MinGW');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.c');
                        fs_1.default.writeFileSync(src, (0, runnerHelper_1.injectStdoutUnbuffering)(code, 'c'));
                        compile('gcc', ['-std=c11', '-O2', '-Wall', '-o', binaryPath, 'main.c'], runDir, () => {
                            startProcess(binaryPath, [], runDir);
                        });
                        break;
                    }
                    // ── C++ ─────────────────────────────────────────────────────────────
                    case 'cpp': {
                        if (!(0, runnerHelper_1.compilerExists)('g++')) {
                            notInstalled('G++ (C++ compiler)', 'Install Dev-C++ or MinGW');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.cpp');
                        fs_1.default.writeFileSync(src, (0, runnerHelper_1.injectStdoutUnbuffering)(code, 'cpp'));
                        compile('g++', ['-std=c++17', '-O0', '-Wall', '-o', binaryPath, 'main.cpp'], runDir, () => {
                            startProcess(binaryPath, [], runDir);
                        });
                        break;
                    }
                    // ── Python ──────────────────────────────────────────────────────────
                    case 'python': {
                        const pyCmd = (0, runnerHelper_1.getPythonCmd)();
                        if (!(0, runnerHelper_1.compilerExists)(pyCmd)) {
                            notInstalled('Python', 'Download from https://python.org');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.py');
                        fs_1.default.writeFileSync(src, code);
                        startProcess(pyCmd, ['-u', 'main.py'], runDir);
                        break;
                    }
                    // ── Java ────────────────────────────────────────────────────────────
                    case 'java': {
                        if (!(0, runnerHelper_1.compilerExists)('javac')) {
                            notInstalled('Java JDK', 'Download from https://adoptium.net');
                            return;
                        }
                        const className = (0, runnerHelper_1.getJavaClassName)(code);
                        const src = path_1.default.join(runDir, `${className}.java`);
                        fs_1.default.writeFileSync(src, code);
                        compile('javac', [`${className}.java`], runDir, () => {
                            startProcess('java', ['-cp', runDir, className], runDir);
                        });
                        break;
                    }
                    // ── JavaScript ──────────────────────────────────────────────────────
                    case 'javascript':
                    case 'node': {
                        const src = path_1.default.join(runDir, 'main.js');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('node', ['main.js'], runDir);
                        break;
                    }
                    // ── TypeScript ──────────────────────────────────────────────────────
                    case 'typescript': {
                        // Strip conflicting 'declare var' for globals TypeScript already declares (TS 4.4+ includes console, etc.)
                        const builtinGlobals = ['require', 'process', 'console', 'module', '__dirname', '__filename', 'Buffer', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'];
                        const cleanCode = code.split('\n').filter((line) => {
                            const trimmed = line.trim();
                            return !builtinGlobals.some(g => trimmed === `declare var ${g}: any;` || trimmed === `declare var ${g}: any`);
                        }).join('\n');
                        const src = path_1.default.join(runDir, 'main.ts');
                        fs_1.default.writeFileSync(src, cleanCode);
                        const localTsc = path_1.default.resolve(__dirname, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');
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
                        fs_1.default.writeFileSync(path_1.default.join(runDir, 'tsconfig.json'), tscfg);
                        compile('node', [localTsc, '--project', path_1.default.join(runDir, 'tsconfig.json')], runDir, () => {
                            startProcess('node', ['main.js'], runDir);
                        });
                        break;
                    }
                    // ── C# ──────────────────────────────────────────────────────────────
                    case 'csharp': {
                        if (!(0, runnerHelper_1.compilerExists)('dotnet')) {
                            notInstalled('.NET SDK', 'Download from https://dotnet.microsoft.com/download');
                            return;
                        }
                        const csprojPath = path_1.default.join(runDir, 'main.csproj');
                        fs_1.default.writeFileSync(csprojPath, runnerHelper_1.CS_PROJ_CONTENT);
                        const programPath = path_1.default.join(runDir, 'Program.cs');
                        fs_1.default.writeFileSync(programPath, code);
                        compile('dotnet', ['build', 'main.csproj', '-c', 'Release', '--nologo', '-v', 'q'], runDir, () => {
                            const dllPath = path_1.default.join(runDir, 'bin', 'Release', 'net8.0', 'main.dll');
                            startProcess('dotnet', [dllPath], runDir);
                        });
                        break;
                    }
                    // ── Go ──────────────────────────────────────────────────────────────
                    case 'go': {
                        if (!(0, runnerHelper_1.compilerExists)('go')) {
                            notInstalled('Go', 'Download from https://go.dev/dl/');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.go');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('go', ['run', 'main.go'], runDir);
                        break;
                    }
                    // ── PHP ─────────────────────────────────────────────────────────────
                    case 'php': {
                        if (!(0, runnerHelper_1.compilerExists)('php')) {
                            notInstalled('PHP', 'Download from https://www.php.net/downloads');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.php');
                        let phpCode = code;
                        if (!phpCode.trim().startsWith('<?php')) {
                            phpCode = '<?php\n' + phpCode;
                        }
                        const composerRequires = [...phpCode.matchAll(/\/\/\s*composer\s+require\s+([a-zA-Z0-9_\-\/]+)/gi)].map(m => m[1]);
                        if (composerRequires.length > 0 && !phpCode.includes('vendor/autoload.php')) {
                            phpCode = phpCode.replace(/<\?php/i, '<?php\nrequire_once __DIR__ . "/vendor/autoload.php";\n');
                        }
                        fs_1.default.writeFileSync(src, phpCode);
                        if (composerRequires.length > 0) {
                            if (!(0, runnerHelper_1.compilerExists)('composer')) {
                                notInstalled('Composer', 'Install Composer from https://getcomposer.org/');
                                return;
                            }
                            compile('composer', ['require', ...composerRequires, '--quiet'], runDir, () => {
                                startProcess('php', ['main.php'], runDir);
                            });
                        }
                        else {
                            startProcess('php', ['main.php'], runDir);
                        }
                        break;
                    }
                    // ── Rust ────────────────────────────────────────────────────────────
                    case 'rust': {
                        if (!(0, runnerHelper_1.compilerExists)('rustc')) {
                            notInstalled('Rust', 'Install from https://rustup.rs/');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.rs');
                        fs_1.default.writeFileSync(src, code);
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
                        if (!(0, runnerHelper_1.compilerExists)('kotlinc')) {
                            notInstalled('Kotlin Compiler', 'Install Kotlin from https://kotlinlang.org/');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.kt');
                        fs_1.default.writeFileSync(src, code);
                        const classesDir = path_1.default.join(runDir, 'classes');
                        fs_1.default.mkdirSync(classesDir, { recursive: true, mode: 0o777 });
                        compile('kotlinc', ['main.kt', '-J-Xmx384m', '-J-XX:+TieredCompilation', '-J-XX:TieredStopAtLevel=1', '-d', classesDir], runDir, () => {
                            startProcess('kotlin', ['-J-Xmx256m', '-cp', classesDir, 'MainKt'], runDir);
                        });
                        break;
                    }
                    // ── Lua ─────────────────────────────────────────────────────────────
                    case 'lua': {
                        const luaCmd = (0, runnerHelper_1.compilerExists)('lua') ? 'lua' : ((0, runnerHelper_1.compilerExists)('lua5.4') ? 'lua5.4' : 'lua');
                        if (!(0, runnerHelper_1.compilerExists)(luaCmd)) {
                            notInstalled('Lua', 'Download from https://www.lua.org/');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.lua');
                        fs_1.default.writeFileSync(src, code);
                        startProcess(luaCmd, ['main.lua'], runDir);
                        break;
                    }
                    // ── Bash / Shell ────────────────────────────────────────────────────
                    case 'bash':
                    case 'sh':
                    case 'shell': {
                        const bashCmd = (0, runnerHelper_1.compilerExists)('bash') ? 'bash' : 'sh';
                        if (!(0, runnerHelper_1.compilerExists)(bashCmd)) {
                            notInstalled('Bash', 'Bash is not available on this server');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.sh');
                        fs_1.default.writeFileSync(src, code);
                        startProcess(bashCmd, ['main.sh'], runDir);
                        break;
                    }
                    // ── Ruby ────────────────────────────────────────────────────────────
                    case 'ruby': {
                        if (!(0, runnerHelper_1.compilerExists)('ruby')) {
                            notInstalled('Ruby', 'Download from https://www.ruby-lang.org/');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.rb');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('ruby', ['main.rb'], runDir);
                        break;
                    }
                    // ── Dart ────────────────────────────────────────────────────────────
                    case 'dart': {
                        if (!(0, runnerHelper_1.compilerExists)('dart')) {
                            notInstalled('Dart SDK', 'Download from https://dart.dev/get-dart');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.dart');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('dart', ['run', 'main.dart'], runDir);
                        break;
                    }
                    // ── R ───────────────────────────────────────────────────────────────
                    case 'r': {
                        const rCmd = (0, runnerHelper_1.compilerExists)('Rscript') ? 'Rscript' : ((0, runnerHelper_1.compilerExists)('R') ? 'R' : 'Rscript');
                        if (!(0, runnerHelper_1.compilerExists)(rCmd)) {
                            notInstalled('R', 'Download from https://www.r-project.org/');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.R');
                        fs_1.default.writeFileSync(src, code);
                        startProcess(rCmd, ['main.R'], runDir);
                        break;
                    }
                    // ── Perl ────────────────────────────────────────────────────────────
                    case 'perl': {
                        if (!(0, runnerHelper_1.compilerExists)('perl')) {
                            notInstalled('Perl', 'Download from https://www.perl.org/');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.pl');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('perl', ['main.pl'], runDir);
                        break;
                    }
                    // ── Swift ───────────────────────────────────────────────────────────
                    case 'swift': {
                        if (!(0, runnerHelper_1.compilerExists)('swift')) {
                            notInstalled('Swift', 'Download from https://swift.org/download/');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.swift');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('swift', ['main.swift'], runDir);
                        break;
                    }
                    // ── Scala ───────────────────────────────────────────────────────────
                    case 'scala': {
                        if (!(0, runnerHelper_1.compilerExists)('scala')) {
                            notInstalled('Scala', 'Download from https://www.scala-lang.org/');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.scala');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('scala', ['-nc', '-J-Xmx384m', '-J-XX:+TieredCompilation', '-J-XX:TieredStopAtLevel=1', 'main.scala'], runDir);
                        break;
                    }
                    // ── Julia ───────────────────────────────────────────────────────────
                    case 'julia': {
                        if (!(0, runnerHelper_1.compilerExists)('julia')) {
                            notInstalled('Julia', 'Download from https://julialang.org/downloads/');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.jl');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('julia', ['main.jl'], runDir);
                        break;
                    }
                    case 'zig': {
                        if (!(0, runnerHelper_1.compilerExists)('zig')) {
                            notInstalled('Zig', 'Download from https://ziglang.org/download/');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.zig');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('zig', ['run', 'main.zig'], runDir);
                        break;
                    }
                    case 'nim': {
                        if (!(0, runnerHelper_1.compilerExists)('nim')) {
                            notInstalled('Nim', 'Install nim');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.nim');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('nim', ['compile', '--run', '--hints:off', 'main.nim'], runDir);
                        break;
                    }
                    case 'crystal': {
                        if (!(0, runnerHelper_1.compilerExists)('crystal')) {
                            notInstalled('Crystal', 'Install crystal');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.cr');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('crystal', ['run', 'main.cr'], runDir);
                        break;
                    }
                    case 'groovy': {
                        if (!(0, runnerHelper_1.compilerExists)('groovy')) {
                            notInstalled('Groovy', 'Install groovy');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.groovy');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('groovy', ['main.groovy'], runDir);
                        break;
                    }
                    case 'racket': {
                        if (!(0, runnerHelper_1.compilerExists)('racket')) {
                            notInstalled('Racket', 'Install racket');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.rkt');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('racket', ['main.rkt'], runDir);
                        break;
                    }
                    case 'elixir': {
                        if (!(0, runnerHelper_1.compilerExists)('elixir')) {
                            notInstalled('Elixir', 'Install elixir');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.exs');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('elixir', ['main.exs'], runDir);
                        break;
                    }
                    case 'erlang': {
                        if (!(0, runnerHelper_1.compilerExists)('escript')) {
                            notInstalled('Erlang', 'Install erlang');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.erl');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('escript', ['main.erl'], runDir);
                        break;
                    }
                    case 'deno': {
                        if (!(0, runnerHelper_1.compilerExists)('deno')) {
                            notInstalled('Deno', 'Install deno');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.ts');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('deno', ['run', 'main.ts'], runDir);
                        break;
                    }
                    case 'bun': {
                        if (!(0, runnerHelper_1.compilerExists)('bun')) {
                            notInstalled('Bun', 'Install bun');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.ts');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('bun', ['run', 'main.ts'], runDir);
                        break;
                    }
                    case 'tcl': {
                        if (!(0, runnerHelper_1.compilerExists)('tclsh')) {
                            notInstalled('Tcl', 'Install tcl');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.tcl');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('tclsh', ['main.tcl'], runDir);
                        break;
                    }
                    case 'awk': {
                        if (!(0, runnerHelper_1.compilerExists)('awk')) {
                            notInstalled('AWK', 'Install gawk');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.awk');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('awk', ['-f', 'main.awk'], runDir);
                        break;
                    }
                    case 'fortran': {
                        if (!(0, runnerHelper_1.compilerExists)('gfortran')) {
                            notInstalled('Fortran', 'Install gfortran');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.f90');
                        const out = path_1.default.join(runDir, 'main.out');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('sh', ['-c', `gfortran "${src}" -o "${out}" && "${out}"`], runDir);
                        break;
                    }
                    case 'nasm': {
                        if (!(0, runnerHelper_1.compilerExists)('nasm')) {
                            notInstalled('NASM', 'Install nasm');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.asm');
                        const obj = path_1.default.join(runDir, 'main.o');
                        const out = path_1.default.join(runDir, 'main.out');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('sh', ['-c', `nasm -f elf64 "${src}" -o "${obj}" && ld "${obj}" -o "${out}" && "${out}"`], runDir);
                        break;
                    }
                    case 'prolog': {
                        if (!(0, runnerHelper_1.compilerExists)('swipl')) {
                            notInstalled('Prolog', 'Install swi-prolog');
                            return;
                        }
                        const src = path_1.default.join(runDir, 'main.pl');
                        fs_1.default.writeFileSync(src, code);
                        startProcess('swipl', ['-q', '-f', 'main.pl', '-g', 'main', '-t', 'halt'], runDir);
                        break;
                    }
                    default:
                        send('stderr', `Unsupported language: ${language}\r\n`);
                        send('exit', 1);
                        cleanup();
                }
                // ── STDIN ──────────────────────────────────────────────────────────────
            }
            else if (payload.type === 'stdin') {
                writeStdin(payload.data);
                // ── STOP ───────────────────────────────────────────────────────────────
            }
            else if (payload.type === 'stop') {
                cleanup();
                send('exit', 0);
            }
        }
        catch (err) {
            console.error('WS message error:', err);
            send('stderr', `Error: ${err.message || 'Unknown error'}\r\n`);
            send('exit', 1);
            cleanup();
        }
    });
    ws.on('error', (err) => { console.error('WS error:', err); cleanup(); });
    ws.on('close', cleanup);
}
//# sourceMappingURL=wsRunner.js.map