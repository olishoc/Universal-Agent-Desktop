#!/usr/bin/python3
"""UAD experiment batch: pass a JSON array on stdin. No host shell or writable project mount.

Uses warm fork-isolated sandbox workers (one systemd-run/bwrap cgroup per slot) for multi-job
1-unit sweeps so NumPy/SciPy import once and each experiment forks in ~2ms with full memory/RNG
isolation, zero cross-job state leakage, hard per-job wall timeout, and identical cgroup limits.
"""
import concurrent.futures, fcntl, json, os, pathlib, queue, signal, socket, subprocess, sys, threading, time

HOME = pathlib.Path.home()
LAB = HOME / '.local/share/desktop-lab'
PYROOT = (LAB / 'bin/python').resolve().parent.parent
SITES = LAB / 'lib/python3.12/site-packages'
RUNTIME = pathlib.Path('/run/user') / str(os.getuid())
ROOT = RUNTIME / 'uad-lab'
SOCK = ROOT / 'warm.sock'
MAX_BATCH = 64
if not os.environ.get('XDG_RUNTIME_DIR'):
    os.environ['XDG_RUNTIME_DIR'] = str(RUNTIME)


def reserve(count):
    ROOT.mkdir(mode=0o700, exist_ok=True)
    # Acquire atomically or release all partial locks before retrying:
    # avoids both deadlocks and head-of-line blocking behind larger jobs.
    while True:
        with (ROOT / 'allocate').open('a') as guard:
            fcntl.flock(guard, fcntl.LOCK_EX)
            slots = []
            for i in range(4):
                slot = (ROOT / str(i)).open('a')
                try:
                    fcntl.flock(slot, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    slot.close()
                    continue
                slots.append(slot)
                if len(slots) == count:
                    return slots
            for slot in slots:
                slot.close()
        time.sleep(0.01)


def validate(batch):
    if not isinstance(batch, list) or not 1 <= len(batch) <= MAX_BATCH:
        raise ValueError(f'Expected 1–{MAX_BATCH} experiments')
    for job in batch:
        if not isinstance(job, dict) or set(job) - {'name', 'code', 'units', 'seconds'}:
            raise ValueError('Expected name, code, optional units and seconds')
        for key, limit in [('name', 80), ('code', 64000)]:
            if not isinstance(job.get(key), str) or not 0 < len(job[key]) <= limit:
                raise ValueError(key)
        for key, limit in [('units', 4), ('seconds', 3600)]:
            if type(job.get(key, 1)) != int or not 1 <= job.get(key, 1) <= limit:
                raise ValueError(key)
    if len(set(j['name'] for j in batch)) != len(batch):
        raise ValueError('Use unique experiment names')


def _sandbox_cmd(units, seconds):
    args = [
        '/usr/bin/systemd-run', '--user', '--quiet', '--wait', '--pipe', '--collect', '--slice=uad-lab.slice',
        f'-pCPUQuota={units * 100}%', f'-pMemoryMax={units * 1024}M', '-pMemorySwapMax=0',
        '-pTasksMax=64', '-pNice=12', '-pKillMode=control-group', '-pTimeoutStopSec=2',
        f'-pRuntimeMaxSec={seconds}', '-pLimitCORE=0', '/usr/bin/bwrap', '--die-with-parent',
        '--unshare-all', '--new-session', '--clearenv', '--ro-bind', '/usr', '/usr',
        '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
        '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--chdir', '/tmp',
        '--setenv', 'HOME', '/tmp', '--setenv', 'PATH', '/usr/bin',
    ]
    for pkg in ['numpy', 'numpy.libs', 'scipy', 'scipy.libs']:
        if (SITES / pkg).is_dir():
            args += ['--ro-bind', str(SITES / pkg), '/packages/' + pkg]
    for var in ['OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'NUMEXPR_NUM_THREADS']:
        args += ['--setenv', var, str(units)]
    args += ['--ro-bind', str(PYROOT), '/runtime', '--setenv', 'PYTHONPATH', '/packages', '/runtime/bin/python3.12']
    return args


def _drain_stream(stream):
    out = stream.read(12000)
    tail = b''
    while chunk := stream.read(16384):
        tail = (tail + chunk)[-2048:]
    return (out + (b'\n[truncated]\n' + tail if tail else b'')).decode(errors='replace')


def run_cold(job):
    units, seconds = job.get('units', 1), job.get('seconds', 120)
    slots = reserve(units)
    start = time.monotonic()
    try:
        args = _sandbox_cmd(units, seconds) + ['-BSu', '-']
        with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as p:
            try:
                p.stdin.write(job['code'].encode())
                p.stdin.close()
            except BrokenPipeError:
                pass
            output = _drain_stream(p.stdout)
            rc = p.wait()
        return dict(name=job['name'], units=units, elapsed=round(time.monotonic() - start, 3),
                    ok=rc == 0, exit=rc, mode='cold', output=output)
    finally:
        for slot in slots:
            slot.close()


_WARM_WORKER = r"""
import json, os, select, signal, sys, time, traceback
try:
    import numpy
except Exception:
    pass
try:
    import scipy, scipy.linalg
except Exception:
    pass
sys.stdout.write('READY\n')
sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        break
    req = json.loads(line)
    code = req['code']
    timeout = float(req.get('seconds', 120))
    r_fd, w_fd = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.setsid()
        os.close(r_fd)
        os.dup2(w_fd, 1)
        os.dup2(w_fd, 2)
        if w_fd > 2:
            os.close(w_fd)
        signal.signal(signal.SIGPIPE, signal.SIG_DFL)
        rc = 0
        try:
            ns = {'__name__': '__main__', '__file__': '<exp>'}
            exec(compile(code, '<exp>', 'exec'), ns)
        except SystemExit as e:
            c = e.code
            if c is None:
                rc = 0
            elif isinstance(c, int):
                rc = c & 255
            else:
                sys.stderr.write(str(c) + '\n')
                rc = 1
        except BaseException:
            traceback.print_exc()
            rc = 1
        finally:
            try:
                sys.stdout.flush()
                sys.stderr.flush()
            except Exception:
                pass
            os._exit(rc)
    os.close(w_fd)
    deadline = time.monotonic() + timeout
    head = bytearray()
    tail = bytearray()
    timed_out = False
    while True:
        rem = deadline - time.monotonic()
        if rem <= 0:
            timed_out = True
            try:
                os.killpg(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            break
        ready, _, _ = select.select([r_fd], [], [], min(rem, 0.25))
        if not ready:
            continue
        chunk = os.read(r_fd, 16384)
        if not chunk:
            break
        if len(head) < 12000:
            need = 12000 - len(head)
            head.extend(chunk[:need])
            chunk = chunk[need:]
        if chunk:
            tail.extend(chunk)
            if len(tail) > 2048:
                del tail[:-2048]
    os.close(r_fd)
    _, status = os.waitpid(pid, 0)
    if timed_out:
        rc = 124
        tail.extend(b'\n[timed out]\n')
    elif os.WIFEXITED(status):
        rc = os.WEXITSTATUS(status)
    elif os.WIFSIGNALED(status):
        rc = 128 + os.WTERMSIG(status)
    else:
        rc = 1
    out = bytes(head) + (b'\n[truncated]\n' + bytes(tail) if tail else b'')
    sys.stdout.write(json.dumps({'ok': rc == 0, 'exit': rc, 'output': out.decode(errors='replace')}) + '\n')
    sys.stdout.flush()
"""


def _warm_worker_loop(q, results, total_timeout):
    slots = reserve(1)
    proc = None
    try:
        args = _sandbox_cmd(1, min(3600, max(30, total_timeout))) + ['-BSu', '-c', _WARM_WORKER]
        proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
        ready = proc.stdout.readline().strip()
        if ready != 'READY':
            # Worker failed to boot; drain remaining jobs via cold fallback.
            while True:
                try:
                    job = q.get_nowait()
                except queue.Empty:
                    break
                results.put(run_cold(job))
            return
        while True:
            try:
                job = q.get_nowait()
            except queue.Empty:
                break
            start = time.monotonic()
            try:
                proc.stdin.write(json.dumps({'code': job['code'], 'seconds': job.get('seconds', 120)}) + '\n')
                proc.stdin.flush()
                line = proc.stdout.readline()
                if not line:
                    # Worker died (e.g. cgroup OOM). Report failure and exit worker loop.
                    rc = proc.wait(timeout=2) if proc.poll() is None else proc.returncode
                    err = proc.stderr.read(2048) if proc.stderr else ''
                    results.put(dict(name=job['name'], units=1, elapsed=round(time.monotonic() - start, 3),
                                     ok=False, exit=rc or 137, mode='warm', output=err or 'Worker exited unexpectedly'))
                    break
                data = json.loads(line)
                results.put(dict(name=job['name'], units=1, elapsed=round(time.monotonic() - start, 3),
                                 ok=bool(data['ok']), exit=int(data['exit']), mode='warm', output=data['output']))
            except Exception as e:
                results.put(dict(name=job['name'], units=1, elapsed=round(time.monotonic() - start, 3),
                                 ok=False, exit=1, mode='warm', output=str(e)))
                break
    finally:
        if proc is not None:
            try:
                if proc.stdin:
                    proc.stdin.close()
                proc.wait(timeout=3)
            except Exception:
                proc.kill()
        for slot in slots:
            slot.close()


def execute_batch(batch, force_cold=False):
    validate(batch)
    unit1 = [j for j in batch if j.get('units', 1) == 1]
    others = [j for j in batch if j.get('units', 1) > 1]
    use_warm = (not force_cold) and len(unit1) >= 2
    if not use_warm:
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            futures = [pool.submit(run_cold, job) for job in batch]
            for future in concurrent.futures.as_completed(futures):
                yield future.result()
        return

    q = queue.Queue()
    for job in unit1:
        q.put(job)
    results = queue.Queue()
    n_workers = min(4, len(unit1))
    total_timeout = sum(j.get('seconds', 120) for j in unit1) + 30
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        futs = [pool.submit(_warm_worker_loop, q, results, total_timeout) for _ in range(n_workers)]
        other_futs = [pool.submit(run_cold, job) for job in others]
        emitted = 0
        while emitted < len(unit1):
            try:
                yield results.get(timeout=0.05)
                emitted += 1
            except queue.Empty:
                if all(f.done() for f in futs) and results.empty():
                    # If any warm workers crashed early, run leftover queued items via cold fallback.
                    leftover = []
                    while True:
                        try:
                            leftover.append(q.get_nowait())
                        except queue.Empty:
                            break
                    if not leftover:
                        break
                    for res in pool.map(run_cold, leftover):
                        yield res
                        emitted += 1
                    break
        for f in futs:
            f.result()
        for f in concurrent.futures.as_completed(other_futs):
            yield f.result()


def _try_daemon(batch):
    """Send 1-unit jobs to the persistent warm Unix-socket daemon if live (~15ms/job)."""
    if not SOCK.exists() or any(j.get('units', 1) != 1 for j in batch):
        return None
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(0.25)
            s.connect(str(SOCK))
            s.settimeout(max(30.0, sum(j.get('seconds', 120) for j in batch) + 15.0))
            s.sendall((json.dumps({'cmd': 'run', 'jobs': batch}) + '\n').encode())
            buf = b''
            results = []
            while True:
                chunk = s.recv(65536)
                if not chunk:
                    break
                buf += chunk
                while b'\n' in buf:
                    line, buf = buf.split(b'\n', 1)
                    if line.strip():
                        results.append(json.loads(line.decode()))
            if len(results) == len(batch):
                return results
    except OSError:
        return None
    return None


def _daemon_cmd(cmd):
    if not SOCK.exists():
        return None
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(2.0)
            s.connect(str(SOCK))
            s.sendall((json.dumps({'cmd': cmd}) + '\n').encode())
            data = s.recv(4096).decode(errors='replace').strip()
            return json.loads(data) if data else None
    except (OSError, ValueError):
        return None


def serve_daemon(idle_sec=300, n_workers=4):
    """Persistent 4-slot warm fork-isolated sandbox pool with idle auto-exit."""
    ROOT.mkdir(mode=0o700, exist_ok=True)
    if _daemon_cmd('ping'):
        return
    try:
        SOCK.unlink()
    except FileNotFoundError:
        pass
    job_q = queue.Queue()
    stop_evt = threading.Event()
    last_activity = [time.monotonic()]
    stats = {'completed': 0, 'failed': 0, 'started_at': time.time()}
    stats_lock = threading.Lock()
    workers_ready = threading.Semaphore(0)

    def daemon_worker(wid):
        proc = None
        def boot():
            args = _sandbox_cmd(1, 3600) + ['-BSu', '-c', _WARM_WORKER]
            p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
            if p.stdout.readline().strip() != 'READY':
                p.kill()
                raise RuntimeError('Warm sandbox failed to boot')
            return p
        try:
            proc = boot()
            workers_ready.release()
            while not stop_evt.is_set():
                try:
                    job, reply_fn = job_q.get(timeout=0.25)
                except queue.Empty:
                    continue
                if job is None:
                    break
                last_activity[0] = time.monotonic()
                t0 = time.monotonic()
                try:
                    if proc is None or proc.poll() is not None:
                        proc = boot()
                    proc.stdin.write(json.dumps({'code': job['code'], 'seconds': job.get('seconds', 120)}) + '\n')
                    proc.stdin.flush()
                    line = proc.stdout.readline()
                    if not line:
                        rc = proc.wait(timeout=2) if proc.poll() is None else proc.returncode
                        proc = None
                        res = dict(name=job['name'], units=1, elapsed=round(time.monotonic() - t0, 3),
                                   ok=False, exit=rc or 137, mode='daemon', output='Worker died unexpectedly')
                    else:
                        data = json.loads(line)
                        res = dict(name=job['name'], units=1, elapsed=round(time.monotonic() - t0, 3),
                                   ok=bool(data['ok']), exit=int(data['exit']), mode='daemon', output=data['output'])
                except Exception as e:
                    res = dict(name=job['name'], units=1, elapsed=round(time.monotonic() - t0, 3),
                               ok=False, exit=1, mode='daemon', output=str(e))
                    if proc is not None:
                        try:
                            proc.kill()
                        except Exception:
                            pass
                        proc = None
                last_activity[0] = time.monotonic()
                with stats_lock:
                    stats['completed'] += 1
                    if not res['ok']:
                        stats['failed'] += 1
                reply_fn(res)
        finally:
            if proc is not None:
                try:
                    proc.stdin.close()
                    proc.wait(timeout=2)
                except Exception:
                    proc.kill()

    n_workers = max(1, min(4, int(n_workers)))
    threads = [threading.Thread(target=daemon_worker, args=(i,), daemon=True) for i in range(n_workers)]
    for t in threads:
        t.start()
    for _ in range(n_workers):
        workers_ready.acquire(timeout=15)

    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(str(SOCK))
    os.chmod(SOCK, 0o600)
    srv.listen(32)
    srv.settimeout(0.5)

    def handle_client(conn):
        try:
            conn.settimeout(10.0)
            buf = b''
            while b'\n' not in buf:
                chunk = conn.recv(65536)
                if not chunk:
                    return
                buf += chunk
                if len(buf) > 512000:
                    return
            req = json.loads(buf.split(b'\n', 1)[0].decode())
            cmd = req.get('cmd')
            last_activity[0] = time.monotonic()
            if cmd == 'ping':
                with stats_lock:
                    conn.sendall((json.dumps({'ok': True, 'workers': n_workers, 'queued': job_q.qsize(), **stats}) + '\n').encode())
                return
            if cmd == 'stop':
                conn.sendall(b'{"ok":true,"stopping":true}\n')
                stop_evt.set()
                return
            if cmd == 'run':
                jobs = req.get('jobs', [])
                validate(jobs)
                out_q = queue.Queue()
                def push(res):
                    out_q.put(res)
                for j in jobs:
                    job_q.put((j, push))
                for _ in range(len(jobs)):
                    res = out_q.get()
                    conn.sendall((json.dumps(res) + '\n').encode())
        except Exception as e:
            try:
                conn.sendall((json.dumps({'ok': False, 'exit': 1, 'output': str(e)}) + '\n').encode())
            except OSError:
                pass
        finally:
            conn.close()

    def _sig(_s, _f):
        stop_evt.set()
    signal.signal(signal.SIGTERM, _sig)
    signal.signal(signal.SIGINT, _sig)
    try:
        while not stop_evt.is_set():
            if idle_sec > 0 and job_q.empty() and (time.monotonic() - last_activity[0]) > idle_sec:
                break
            try:
                conn, _ = srv.accept()
            except socket.timeout:
                continue
            threading.Thread(target=handle_client, args=(conn,), daemon=True).start()
    finally:
        stop_evt.set()
        for _ in threads:
            job_q.put((None, lambda _r: None))
        for t in threads:
            t.join(timeout=3)
        srv.close()
        try:
            SOCK.unlink()
        except FileNotFoundError:
            pass


if __name__ == '__main__':
    args = sys.argv[1:]
    if '--daemon' in args:
        idle = 300
        if '--idle' in args:
            idle = int(args[args.index('--idle') + 1])
        serve_daemon(idle_sec=idle)
        sys.exit(0)
    if '--stop-daemon' in args:
        res = _daemon_cmd('stop')
        print(json.dumps(res or {'ok': False, 'running': False}))
        sys.exit(0)
    if '--daemon-status' in args:
        res = _daemon_cmd('ping')
        print(json.dumps(res or {'ok': False, 'running': False}))
        sys.exit(0 if res else 1)
    force_cold = '--cold' in args
    batch = json.load(sys.stdin)
    validate(batch)
    ok = True
    fast = None if force_cold else _try_daemon(batch)
    stream = fast if fast is not None else execute_batch(batch, force_cold=force_cold)
    for result in stream:
        print(json.dumps(result), flush=True)
        ok &= result['ok']
    sys.exit(0 if ok else 1)
