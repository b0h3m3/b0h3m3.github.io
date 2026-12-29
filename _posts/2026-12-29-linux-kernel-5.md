---
title: "리눅스 커널 5장: 프로세스와 스레드"
description: "커널에게 프로세스와 스레드는 같은 자료구조다."
date: 2026-12-29 09:05:00 +0900
cat: security
permalink: /security/5/
---

커널에게 프로세스와 스레드는 같은 자료구조다. 둘 다 `struct task_struct` 하나로 표현되고, 메모리와 파일 같은 자원을 다른 태스크와 공유하느냐만 다르다. 권한 정보와 namespace도 이 구조체에서 출발해 찾아간다.

## task\_struct

`include/linux/sched.h`의 `task_struct`에는 수백 개의 필드가 있다. 자주 만나는 것만 고르면 다음과 같다.

```c
struct task_struct {
        unsigned int            __state;       /* 실행 상태 */
        void                    *stack;        /* 커널 스택 */
        struct sched_entity     se;            /* 스케줄러용 정보 */
        const struct sched_class *sched_class;
        struct mm_struct        *mm;           /* 주소 공간 */
        pid_t                   pid;           /* 스레드마다 다른 번호 */
        pid_t                   tgid;          /* 프로세스 번호 */
        struct task_struct __rcu *real_parent;
        struct list_head        children;
        const struct cred __rcu *real_cred;    /* 남이 나를 다룰 때의 자격 */
        const struct cred __rcu *cred;         /* 내가 남을 다룰 때의 자격 */
        char                    comm[TASK_COMM_LEN];  /* 이름 */
        struct fs_struct        *fs;           /* 루트와 현재 디렉터리 */
        struct files_struct     *files;        /* 열린 파일 표 */
        struct nsproxy          *nsproxy;      /* namespace 묶음 */
        struct signal_struct    *signal;       /* 프로세스 단위 시그널 */
        struct seccomp          seccomp;
        struct css_set __rcu    *cgroups;
        ...
};
```

대부분이 포인터라는 점이 중요하다. 두 태스크가 같은 `mm`을 가리키면 메모리를 공유하고, 같은 `nsproxy`를 가리키면 같은 namespace 묶음을 쓴다.

커널 코드에서 `current`는 지금 이 CPU에서 실행 중인 태스크를 가리킨다. [4장](/security/4/)의 `current->nsproxy->uts_ns->user_ns`는 "지금 시스템 콜을 부른 태스크의 namespace 묶음에서 UTS namespace를 찾고, 그것을 소유한 user namespace"라고 읽으면 된다.

## PID, TID, TGID

커널의 용어와 사용자 공간의 용어가 어긋나서 헷갈리기 쉽다.

| 사용자 공간의 말 | 커널의 필드 | 얻는 방법 |
| --- | --- | --- |
| 프로세스 ID | `tgid` | `getpid()` |
| 스레드 ID | `pid` | `gettid()` |

스레드가 하나인 프로세스는 두 값이 같다. 스레드를 더 만들면 새 태스크는 새 `pid`를 받고 `tgid`는 첫 스레드와 같다. 사용자 공간이 보기에 한 프로세스인 태스크들을 커널에서는 **스레드 그룹**이라 부른다.

PID namespace가 있으면 태스크 하나가 층마다 다른 번호를 가진다. 이를 위해 커널은 번호를 정수가 아니라 `struct pid`로 다룬다.

```c
struct upid {
        int nr;                       /* 이 층에서 보이는 번호 */
        struct pid_namespace *ns;     /* 어느 층인가 */
};

struct pid {
        refcount_t count;
        unsigned int level;           /* 층의 깊이 */
        ...
        struct upid numbers[];        /* 층마다 번호 하나 */
};
```

컨테이너 안에서 1번인 프로세스가 호스트에서는 30562번으로 보이는 이유가 `numbers[]` 배열이다.

## 태스크 만들기: fork, clone

`fork()`는 자신과 똑같은 프로세스를 만든다. 커널에서는 `fork`, `vfork`, `clone`, `clone3`가 모두 `kernel_clone()`으로 모인다. `fork`는 플래그가 없는 `clone`일 뿐이다.

```c
SYSCALL_DEFINE0(fork)
{
        struct kernel_clone_args args = {
                .exit_signal = SIGCHLD,
        };
        return kernel_clone(&args);
}
```

`kernel_clone()`은 `copy_process()`로 새 `task_struct`를 만들고, `wake_up_new_task()`로 실행 대기열에 넣는다. `copy_process()`는 자원마다 "복사할 것인가, 공유할 것인가"를 플래그로 정한다.

| 플래그 | 켜면 | 끄면 |
| --- | --- | --- |
| `CLONE_VM` | 주소 공간을 공유 | 복사(COW) |
| `CLONE_FILES` | 파일 표를 공유 | 표를 복사 |
| `CLONE_FS` | 현재 디렉터리와 루트를 공유 | 복사 |
| `CLONE_SIGHAND` | 시그널 처리기를 공유 | 복사 |
| `CLONE_THREAD` | 같은 스레드 그룹 | 새 프로세스 |
| `CLONE_NEWUSER`, `CLONE_NEWNET` 등 | 새 namespace를 만든다 | 부모의 것을 쓴다 |

`pthread_create()`는 위쪽 다섯 개를 모두 켠 `clone`이다. 스레드와 프로세스가 별개의 개념이 아니라 공유하는 정도의 차이라는 말의 뜻이 이것이다.

파일 표를 복사하더라도 표의 각 칸이 가리키는 `struct file`은 부모와 자식이 공유한다. 부모가 연 파일을 자식도 쓸 수 있고 파일의 읽기 위치도 함께 움직인다. 열린 파일이 프로세스의 경계를 넘어 전달되는 첫 번째 경로다. 두 번째 경로는 유닉스 소켓을 통한 전달이다.

## 쓰기 시 복사

`fork`가 부모의 메모리를 전부 복사하면 매우 느릴 것이다. 커널은 페이지 테이블만 복사하고 양쪽 모두 읽기 전용으로 바꾼다. 어느 한쪽이 쓰려고 하면 그때 페이지 폴트가 나고, 커널이 그 페이지만 복사한다. 이것이 **쓰기 시 복사**(COW, copy-on-write)다.

1,000개의 페이지에 값을 쓴 다음 `fork`하고, 자식에서 읽기와 쓰기의 폴트 횟수를 세는 프로그램이다. 헤더는 생략했다.

```c
static long faults(void)
{
    struct rusage u;
    getrusage(RUSAGE_SELF, &u);
    return u.ru_minflt;
}

int main(void)
{
    size_t page = 4096, n = 1000;
    char *p = aligned_alloc(page, page * n);

    long a = faults();
    for (size_t i = 0; i < n; i++)
        p[i * page] = 1;
    long b = faults();
    printf("first write: %ld faults\n", b - a);
    fflush(stdout);

    if (fork() == 0) {
        volatile char sum = 0;
        long c = faults();
        for (size_t i = 0; i < n; i++)
            sum += p[i * page];
        long d = faults();
        for (size_t i = 0; i < n; i++)
            p[i * page] = 2;
        long e = faults();
        printf("child read: %ld faults, child write: %ld faults\n", d - c, e - d);
        return 0;
    }
    wait(NULL);
    printf("parent still sees %d\n", p[0]);
    return 0;
}
```

리눅스 6.18.44에서 실행한 결과다.

```
first write: 1000 faults
child read: 0 faults, child write: 1000 faults
parent still sees 1
```

첫 줄은 메모리를 할당만 해서는 물리 메모리가 붙지 않는다는 것을 보여 준다. 처음 쓸 때 페이지마다 폴트가 한 번씩 났다. 자식이 읽을 때는 부모의 페이지를 그대로 보므로 폴트가 없고, 쓸 때는 페이지마다 복사가 일어났다. 자식이 2를 써도 부모는 여전히 1을 본다.

이 방식은 보안에도 중요하다. 2016년에 공개된 Dirty COW(CVE-2016-5195)는 COW 처리의 경쟁 상태를 이용해, 읽기만 가능한 파일의 내용을 일반 사용자가 바꿀 수 있게 한 취약점이었다.

## 프로그램 실행: execve

`execve()`는 새 프로세스를 만들지 않는다. 지금 프로세스의 내용물을 다른 프로그램으로 바꾼다. PID는 그대로고, 주소 공간은 버리고 새로 만든다. 셸이 명령을 실행할 때 `fork`로 자신을 복제하고 자식에서 `execve`를 부르는 이유다.

커널은 파일의 앞부분을 읽어 형식을 판단한다. `\x7fELF`로 시작하면 ELF 실행 파일로, `#!`로 시작하면 스크립트로 처리한다. ELF라면 코드와 데이터 영역을 주소 공간에 연결하고, 동적 링크된 프로그램이면 `ld.so`를 함께 올린 뒤 그쪽부터 실행한다.

권한이 바뀔 수 있는 지점이라는 것도 기억해야 한다. **setuid** 비트가 켜진 파일을 실행하면 유효 UID가 파일 소유자로 바뀐다. `sudo`나 `passwd`가 이 방식으로 root 권한을 얻는다. 커널은 `bprm_execve()`에서 새 자격 증명을 준비하고, 추적 중인지 다른 태스크와 자원을 공유하는지 확인한 다음에야 권한을 바꾼다.

`execve`를 해도 유지되는 것이 있다. 열린 파일(단, `O_CLOEXEC` 표시가 있으면 닫힌다), namespace, cgroup, seccomp 필터가 그렇다. `unshare`가 namespace를 먼저 만들고 `execve`로 명령을 실행하면, 그 명령이 새 namespace 안에서 도는 이유다.

## 상태

태스크의 상태는 `__state` 필드에 비트로 저장된다.

| 상태 | `ps` 표시 | 뜻 |
| --- | --- | --- |
| `TASK_RUNNING` | R | 실행 중이거나 CPU를 기다린다 |
| `TASK_INTERRUPTIBLE` | S | 사건을 기다린다. 시그널로도 깨어난다 |
| `TASK_UNINTERRUPTIBLE` | D | 사건을 기다린다. 시그널로 깨어나지 않는다 |
| `TASK_KILLABLE` | D | 위와 같지만 종료 시그널에는 깨어난다 |
| `__TASK_STOPPED` | T | `SIGSTOP` 등으로 멈췄다 |
| `EXIT_ZOMBIE` | Z | 끝났지만 부모가 결과를 가져가지 않았다 |

실행 중인 것과 실행을 기다리는 것이 모두 `TASK_RUNNING`이다. `kill -9`로도 죽지 않는 프로세스는 대개 D 상태다. 응답 없는 디스크나 네트워크 파일 시스템을 기다리는 경우가 많다.

## 끝내기: exit와 wait

`exit()`를 부르면 커널의 `do_exit()`가 자원을 하나씩 내려놓는다. 소스에서 순서를 뽑으면 이렇다.

```c
void __noreturn do_exit(long code)
{
        ...
        exit_signals(tsk);           /* 종료 중이라고 표시 */
        ...
        exit_mm();                   /* 주소 공간 */
        exit_sem(tsk);
        exit_shm(tsk);
        exit_files(tsk);             /* 열린 파일 */
        exit_fs(tsk);
        exit_task_namespaces(tsk);   /* namespace */
        ...
        cgroup_exit(tsk);
        exit_notify(tsk, group_dead); /* 부모에게 알림 */
        ...
}
```

"내려놓는다"는 말은 참조 횟수를 줄인다는 뜻이다. 다른 태스크가 같은 namespace를 쓰고 있으면 namespace는 남고, 마지막 사용자가 사라지면 해제된다. `unshare`로 만든 namespace가 명령이 끝나면 없어지는 이유다.

`task_struct` 자체는 바로 사라지지 않는다. 부모가 `wait()`로 종료 코드를 가져갈 때까지 남아 있는데 이것이 **좀비**다. 부모가 먼저 죽으면 자식은 PID 1이나 가까운 대리 부모(subreaper)에게 넘어가 정리된다.

## pidfd

PID는 재사용된다. 30562번에 시그널을 보내려는 순간, 원래 프로세스는 끝나고 다른 프로세스가 그 번호를 받았을 수 있다. **pidfd**는 특정 프로세스를 가리키는 파일 디스크립터로, 번호가 재사용되어도 엉뚱한 프로세스를 가리키지 않는다. `pidfd_open()`으로 얻고 `pidfd_send_signal()`, `setns()` 등에 쓴다.

## 직접 해 보기

두 셸의 공유 관계를 본다. 첫 명령은 스레드가 여러 개인 프로세스의 TID를 보여 준다.

```bash
ps -eLo pid,tid,comm | awk '$1 != $2' | head
```

```bash
grep -E 'Name|^Pid|Tgid|NSpid|Threads|Cap' /proc/self/status
```

PID namespace를 만들면 `NSpid`에 층마다 하나씩 번호가 나온다.

```bash
unshare -Urpf --mount-proc sh -c 'grep NSpid /proc/self/status'
```

`/proc`도 새 PID namespace의 것으로 바꿨기 때문에 여기서는 안쪽 번호만 보인다. 바깥 셸에서 같은 프로세스를 보면 두 개가 보인다.

## 확인 문제

1. 스레드 세 개가 있는 프로세스에는 `task_struct`가 몇 개 있는가? `tgid`는 몇 종류인가?
2. `fork` 직후 자식이 바로 `execve`를 한다면 COW가 특히 유리한 이유는?
3. 일반 사용자일 때 연 소켓을 user namespace에 들어간 뒤에도 쓸 수 있는 이유를 `files`와 `cred`의 관계로 설명하라.

## 풀이

1. `task_struct`는 3개이고 `tgid`는 1종류다.
2. `execve()`는 곧바로 주소 공간을 버린다. 미리 모두 복사했다면 쓰지도 않을 복사에 시간을 들인 것이 된다.
3. 열린 파일은 `files`에 있고 user namespace는 `cred`에 있다. user namespace에 들어가면 `cred`만 바뀌고 열린 파일은 그대로 남는다. 쓸 수는 있지만, 그 소켓이 속한 network namespace도 바뀌지 않는다.

소스는 리눅스 6.18.23 기준이다. 긴 함수는 핵심만 남겼고, 주석 일부는 한국어로 바꿨다.
