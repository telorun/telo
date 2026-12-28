/*
 * A time limit for one SQLite statement, as a loadable extension.
 *
 *   SELECT telo_read_limit(<milliseconds>)   arms the limit
 *   SELECT telo_read_limit(NULL)             disarms it
 *
 * Both of the module's drivers are synchronous and neither exposes sqlite3_interrupt(), so
 * while a statement runs nothing on the host's thread can end it. The first arming starts one
 * watchdog thread for the connection; past the limit it calls sqlite3_interrupt() until it is
 * disarmed. It repeats because SQLite drops an interrupt that lands while no statement runs,
 * as one between the arming and the read would.
 *
 * The watchdog interrupts only while holding the lock that disarming takes, so once a
 * disarming call has run no interrupt can reach a later statement. The disarming statement
 * may itself be interrupted before that; the caller repeats it.
 *
 * Needs nothing beyond the platform's libc (kernel32 on Windows): memory is SQLite's own.
 */
#include "sqlite3ext.h"
SQLITE_EXTENSION_INIT1

/* How often a passed limit interrupts again until it is disarmed. */
#define REPEAT_MS 10

/* The longest single wait. A longer one is cut short, and the watchdog reads the clock again.
 * It keeps the wait's arithmetic within 32 bits on every platform. */
#define LONGEST_WAIT_MS 1000000

/* The longest limit, over a hundred thousand years, so that a deadline never overflows. */
#define LONGEST_LIMIT_MS ((sqlite3_int64)1 << 52)

#ifdef _WIN32

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

typedef SRWLOCK Lock;
typedef CONDITION_VARIABLE Signal;
typedef HANDLE Thread;
#define THREAD_BODY(name) static DWORD WINAPI name(LPVOID argument)
#define THREAD_RESULT 0

static sqlite3_int64 now_ms(void) { return (sqlite3_int64)GetTickCount64(); }
static int lock_init(Lock *lock) { InitializeSRWLock(lock); return 0; }
static void lock_free(Lock *lock) { (void)lock; }
static void lock_take(Lock *lock) { AcquireSRWLockExclusive(lock); }
static void lock_give(Lock *lock) { ReleaseSRWLockExclusive(lock); }
static int signal_init(Signal *signal) { InitializeConditionVariable(signal); return 0; }
static void signal_free(Signal *signal) { (void)signal; }
static void signal_send(Signal *signal) { WakeConditionVariable(signal); }
static void signal_wait(Signal *signal, Lock *lock) { SleepConditionVariableSRW(signal, lock, INFINITE, 0); }
static void signal_wait_ms(Signal *signal, Lock *lock, int ms) {
  SleepConditionVariableSRW(signal, lock, (DWORD)ms, 0);
}
static int thread_start(Thread *thread, LPTHREAD_START_ROUTINE body, void *argument) {
  *thread = CreateThread(0, 0, body, argument, 0, 0);
  return *thread == 0;
}
static void thread_join(Thread thread) {
  WaitForSingleObject(thread, INFINITE);
  CloseHandle(thread);
}

/* Linked without the C runtime, so the library's entry point is its own. */
BOOL WINAPI DllMainCRTStartup(HINSTANCE instance, DWORD reason, LPVOID reserved) {
  (void)instance;
  (void)reason;
  (void)reserved;
  return TRUE;
}

#else

#include <pthread.h>
#include <signal.h>
#include <time.h>

typedef pthread_mutex_t Lock;
typedef pthread_cond_t Signal;
typedef pthread_t Thread;
#define THREAD_BODY(name) static void *name(void *argument)
#define THREAD_RESULT 0

static sqlite3_int64 now_ms(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (sqlite3_int64)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}
static int lock_init(Lock *lock) { return pthread_mutex_init(lock, 0); }
static void lock_free(Lock *lock) { pthread_mutex_destroy(lock); }
static void lock_take(Lock *lock) { pthread_mutex_lock(lock); }
static void lock_give(Lock *lock) { pthread_mutex_unlock(lock); }
static void signal_free(Signal *signal) { pthread_cond_destroy(signal); }
static void signal_send(Signal *signal) { pthread_cond_signal(signal); }
static void signal_wait(Signal *signal, Lock *lock) { pthread_cond_wait(signal, lock); }

#ifdef __APPLE__
static int signal_init(Signal *signal) { return pthread_cond_init(signal, 0); }
static void signal_wait_ms(Signal *signal, Lock *lock, int ms) {
  struct timespec wait;
  wait.tv_sec = ms / 1000;
  wait.tv_nsec = (ms % 1000) * 1000000;
  pthread_cond_timedwait_relative_np(signal, lock, &wait);
}
#else
static int signal_init(Signal *signal) {
  pthread_condattr_t attributes;
  int failed = pthread_condattr_init(&attributes);
  if (failed) return failed;
  failed = pthread_condattr_setclock(&attributes, CLOCK_MONOTONIC);
  if (!failed) failed = pthread_cond_init(signal, &attributes);
  pthread_condattr_destroy(&attributes);
  return failed;
}
static void signal_wait_ms(Signal *signal, Lock *lock, int ms) {
  struct timespec until;
  clock_gettime(CLOCK_MONOTONIC, &until);
  until.tv_sec += ms / 1000;
  until.tv_nsec += (ms % 1000) * 1000000;
  if (until.tv_nsec >= 1000000000) {
    until.tv_sec += 1;
    until.tv_nsec -= 1000000000;
  }
  pthread_cond_timedwait(signal, lock, &until);
}
#endif

/* The host's signals stay its own: none is ever delivered on the watchdog's thread. */
static int thread_start(Thread *thread, void *(*body)(void *), void *argument) {
  sigset_t all, before;
  int failed;
  sigfillset(&all);
  pthread_sigmask(SIG_SETMASK, &all, &before);
  failed = pthread_create(thread, 0, body, argument);
  pthread_sigmask(SIG_SETMASK, &before, 0);
  return failed;
}
static void thread_join(Thread thread) { pthread_join(thread, 0); }

#endif

typedef struct Watchdog {
  sqlite3 *db;
  Lock lock;
  Signal changed;
  Thread thread;
  int started;
  int closing;
  int armed;
  sqlite3_int64 deadline;
} Watchdog;

THREAD_BODY(watch) {
  Watchdog *dog = (Watchdog *)argument;
  lock_take(&dog->lock);
  while (!dog->closing) {
    sqlite3_int64 left;
    if (!dog->armed) {
      signal_wait(&dog->changed, &dog->lock);
      continue;
    }
    left = dog->deadline - now_ms();
    if (left <= 0) {
      sqlite3_interrupt(dog->db);
      left = REPEAT_MS;
    }
    signal_wait_ms(&dog->changed, &dog->lock, left > LONGEST_WAIT_MS ? LONGEST_WAIT_MS : (int)left);
  }
  lock_give(&dog->lock);
  return THREAD_RESULT;
}

static void read_limit(sqlite3_context *context, int count, sqlite3_value **values) {
  Watchdog *dog = (Watchdog *)sqlite3_user_data(context);
  int type = sqlite3_value_type(values[0]);
  sqlite3_int64 ms;
  (void)count;
  if (type == SQLITE_NULL) {
    lock_take(&dog->lock);
    dog->armed = 0;
    lock_give(&dog->lock);
    return;
  }
  /* One driver binds every number as REAL, the other a whole one as INTEGER. */
  ms = type == SQLITE_INTEGER || type == SQLITE_FLOAT ? sqlite3_value_int64(values[0]) : 0;
  if (ms <= 0) {
    sqlite3_result_error(context, "telo_read_limit takes at least 1 millisecond, or NULL", -1);
    return;
  }
  lock_take(&dog->lock);
  if (!dog->started) {
    if (thread_start(&dog->thread, watch, dog)) {
      lock_give(&dog->lock);
      sqlite3_result_error(context, "telo_read_limit could not start its watchdog thread", -1);
      return;
    }
    dog->started = 1;
  }
  dog->deadline = now_ms() + (ms > LONGEST_LIMIT_MS ? LONGEST_LIMIT_MS : ms);
  dog->armed = 1;
  signal_send(&dog->changed);
  lock_give(&dog->lock);
}

/* SQLite calls this as the connection closes, before it unloads the extension. */
static void release_watchdog(void *data) {
  Watchdog *dog = (Watchdog *)data;
  if (dog->started) {
    lock_take(&dog->lock);
    dog->closing = 1;
    signal_send(&dog->changed);
    lock_give(&dog->lock);
    thread_join(dog->thread);
  }
  signal_free(&dog->changed);
  lock_free(&dog->lock);
  sqlite3_free(dog);
}

#ifdef _WIN32
__declspec(dllexport)
#else
__attribute__((visibility("default")))
#endif
int sqlite3_extension_init(sqlite3 *db, char **error, const sqlite3_api_routines *api) {
  Watchdog *dog;
  SQLITE_EXTENSION_INIT2(api);
  (void)error;
  dog = (Watchdog *)sqlite3_malloc64(sizeof(Watchdog));
  if (!dog) return SQLITE_NOMEM;
  dog->db = db;
  dog->started = 0;
  dog->closing = 0;
  dog->armed = 0;
  dog->deadline = 0;
  if (lock_init(&dog->lock)) {
    sqlite3_free(dog);
    return SQLITE_ERROR;
  }
  if (signal_init(&dog->changed)) {
    lock_free(&dog->lock);
    sqlite3_free(dog);
    return SQLITE_ERROR;
  }
  /* On failure SQLite itself calls the destructor. */
  return sqlite3_create_function_v2(db, "telo_read_limit", 1, SQLITE_UTF8 | SQLITE_DIRECTONLY, dog,
                                    read_limit, 0, 0, release_watchdog);
}
