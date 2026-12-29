---
title: "연구 전 커널 사전 학습"
description: "리눅스 커널의 구조, 부팅, 시스템 콜, 프로세스, 스케줄러, 인터럽트, 동기화, 물리 메모리 할당 정리"
date: 2026-12-29 09:00:00 +0900
cat: security
permalink: /security/1/
---

연구를 시작하기 전에 리눅스 커널의 기본을 공부한 내용이다. 커널의 구조에서 시작해 물리 메모리 할당까지 정리했다. 코드는 6.18.23 소스 기준이고, 긴 함수는 필요한 부분만 남겼다.

1. [커널의 역할과 구조](#ch1)
2. [소스 트리와 빌드](#ch2)
3. [부팅](#ch3)
4. [시스템 콜](#ch4)
5. [프로세스와 스레드](#ch5)
6. [스케줄러](#ch6)
7. [인터럽트와 지연 처리](#ch7)
8. [동기화](#ch8)
9. [물리 메모리 할당](#ch9)

## 1. 커널의 역할과 구조 {#ch1}

커널은 하드웨어를 직접 다루고, 여러 프로그램이 하드웨어를 나눠 쓰게 관리하는 프로그램이다. 하는 일은 크게 세 가지다.

- 추상화: 저장 장치가 NVMe든 USB든 프로그램은 똑같이 `open()`, `read()`를 쓴다.
- 자원 관리: CPU 시간, 메모리, 디스크를 프로세스들에게 나눠 준다.
- 보호: 프로세스가 서로의 메모리를 못 보게 하고, 권한 없는 접근을 막는다.

보안 쪽에서는 보호가 핵심이다. 접근 제어를 커널이 하기 때문에 커널이 뚫리면 그 위의 규칙도 소용이 없다.

Ubuntu는 배포판이고 리눅스는 그 안의 커널이다. 셸, glibc, systemd는 전부 커널 밖에서 도는 일반 프로그램이다. 커널 버전은 `uname -r`, 배포판 버전은 `/etc/os-release`에서 본다. 취약점 공지를 볼 때 어느 쪽 버전인지 구분해야 한다.

### 사용자 공간과 커널 공간

x86에는 링 0부터 3까지 권한 단계가 있고 리눅스는 0과 3만 쓴다.

| 구분 | 사용자 공간 | 커널 공간 |
| --- | --- | --- |
| CPU 권한 | 링 3 | 링 0 |
| 도는 코드 | 응용 프로그램, 라이브러리 | 커널, 모듈, 드라이버 |
| 메모리 | 자기 프로세스의 메모리만 | 모든 메모리 |
| 하드웨어 접근 | 불가, 커널에 요청 | 가능 |
| 잘못된 메모리 접근 | 해당 프로세스만 종료 | 시스템 전체가 멈추거나 오염될 수 있음 |

링 3에서 `cli` 같은 특권 명령을 실행하면 CPU가 예외를 일으키고, 커널이 그 프로세스에 시그널을 보내 종료시킨다. 막는 것은 CPU고 커널은 뒤처리를 한다.

### 커널 코드가 실행되는 시점

커널은 계속 돌고 있는 프로그램이 아니라 아래 일이 생겼을 때 실행된다.

1. 시스템 콜: 프로그램이 커널에 요청했을 때
2. 예외: 실행한 명령 때문에 처리할 일이 생겼을 때. 페이지 폴트가 대표적이다.
3. 인터럽트: 네트워크 카드나 타이머 같은 장치가 신호를 보냈을 때
4. 커널 스레드: 커널이 만든 작업. `ps`에서 `[kworker/0:1]`처럼 대괄호로 나온다.

시스템 콜과 예외는 지금 실행 중인 프로세스 때문에 생긴 일이라 프로세스 문맥이라고 한다. 인터럽트는 현재 프로세스와 상관이 없을 수 있다. 그래서 인터럽트 처리 중에 현재 프로세스의 권한을 검사하면 요청과 관계없는 프로세스의 권한을 보게 된다.

### 모놀리식 커널

리눅스는 모놀리식 커널이다. 파일 시스템, 네트워크, 드라이버가 한 주소 공간에서 링 0으로 돈다. 서로 함수 호출로 부를 수 있어 빠르지만 드라이버 하나의 메모리 오류가 커널 전체에 영향을 준다. 마이크로커널(seL4, QNX)은 꼭 필요한 기능만 커널에 두고 나머지는 사용자 공간 서버로 뺀 구조다.

모듈은 실행 중에 커널에 넣고 뺄 수 있는 코드다. 모듈도 링 0에서 돌기 때문에 모듈로 분리했다고 격리되지는 않는다.

### 명령

명령이 쓴 시간을 `user`(자기 코드)와 `sys`(커널)로 나눠 볼 수 있다. `real`이 둘의 합보다 크면 나머지는 디스크 등을 기다린 시간이다.

```bash
time ls -lR /usr > /dev/null
```

2번 프로세스 kthreadd의 자식이 커널 스레드다.

```bash
ps --ppid 2 -o pid,comm | head
```

## 2. 소스 트리와 빌드 {#ch2}

6.18.23은 C, 헤더, 어셈블리만 세어도 약 3,630만 줄이다(주석과 빈 줄 포함). 그중 `drivers/`가 약 2,510만 줄이고, `kernel/`은 약 52만 줄, `mm/`은 약 21만 줄이다.

| 디렉터리 | 내용 |
| --- | --- |
| `arch/` | CPU 구조별 코드. x86은 `arch/x86/` |
| `kernel/` | 프로세스, 스케줄러, 시그널, 자격 증명, namespace 등 핵심 |
| `mm/` | 메모리 관리 |
| `fs/` | VFS와 개별 파일 시스템(`fs/ext4/`, `fs/proc/` 등) |
| `net/` | 네트워크 스택. 공통 코드는 `net/core/`, IPv4는 `net/ipv4/` |
| `security/` | LSM 뼈대와 AppArmor, SELinux, capability |
| `block/` | 블록 I/O 계층 |
| `io_uring/` | 비동기 I/O 인터페이스 |
| `ipc/` | System V IPC와 POSIX 메시지 큐 |
| `drivers/` | 장치 드라이버 |
| `init/` | 부팅 후반의 초기화 |
| `include/` | 공용 헤더. `include/uapi/`는 사용자 공간에 공개되는 부분 |
| `lib/` | 커널용 공용 라이브러리 |
| `rust/` | Rust로 드라이버를 쓰기 위한 바탕 |
| `tools/` | perf, 자체 시험(`tools/testing/selftests/`) 등 사용자 공간 도구 |
| `Documentation/` | 공식 문서 |

`include/uapi/`에 있는 구조체와 상수는 사용자 프로그램과 약속한 부분이라 함부로 못 바꾼다. 이미 컴파일된 프로그램이 깨지기 때문이다. 커널 내부 함수는 버전마다 바뀔 수 있다.

### 버전과 백포트

`6.18.23`에서 `6.18`이 기준 버전, `23`이 수정판 번호다. 기준 버전은 9에서 10주마다 나오고, 일부는 장기 지원(LTS)으로 지정된다.

패치는 메일링 리스트, 서브시스템 관리자, 메인라인 순서로 들어간다. 버그 수정은 안정(stable) 트리로 옮겨지는데 이걸 백포트라고 한다. 배포판은 안정 트리에 자체 패치를 더한다.

배포판은 버전 숫자를 그대로 두고 수정만 가져오기도 한다. 그래서 Ubuntu 커널의 버전 숫자만으로 취약한지 판단하면 안 되고, 보안 공지나 패키지 변경 기록을 봐야 한다.

### 커널 코드에서 자주 나오는 표현

실패는 `-EPERM`, `-ENOMEM` 같은 음수로 돌려준다. C 라이브러리가 이 값을 `-1`과 `errno`로 바꾼다.

포인터를 돌려주는 함수는 실패하면 `ERR_PTR(-ENOMEM)`처럼 오류 번호를 포인터에 담아 주기도 한다. `IS_ERR(p)`로 확인하고 `PTR_ERR(p)`로 꺼낸다. 이런 함수의 결과를 `NULL`과만 비교하면 오류 번호를 주소로 알고 접근하게 된다.

자원을 여러 개 얻는 함수는 `goto`로 정리한다.

```c
ret = step_a();
if (ret)
        return ret;
ret = step_b();
if (ret)
        goto undo_a;
return 0;

undo_a:
        cleanup_a();
        return ret;
```

- `likely`, `unlikely`: 컴파일러에 주는 성능 힌트. 의미는 바뀌지 않는다.
- `__user`: 사용자 공간 주소라는 표시. `copy_from_user()` 같은 함수로만 접근해야 한다. sparse로 검사할 수 있다.
- `container_of`: 멤버의 주소로 바깥 구조체의 주소를 구하는 매크로. 연결 리스트에서 계속 나온다.
- 함수 포인터 구조체: `struct file_operations`처럼 종류마다 다른 함수를 채워 넣는다. `file->f_op->read_iter(...)`가 나오면 그 파일 종류의 `read_iter`를 따로 찾아야 한다.

### 코드 찾기

시스템 콜은 매크로로 정의돼 있어 함수 이름으로는 검색이 안 된다. `sethostname`은 인자가 두 개라 이렇게 찾는다.

```bash
grep -rn 'SYSCALL_DEFINE2(sethostname' kernel/
```

웹에서는 [Bootlin Elixir](https://elixir.bootlin.com/linux/latest/source)로 볼 수 있다. 왼쪽에서 버전을 맞춰야 한다. 어떤 줄이 왜 들어갔는지는 `git blame`으로 커밋을 찾아 `git show`로 본다. 커밋 메시지의 `Fixes:`는 그 버그가 처음 들어온 커밋이다.

### 설정과 빌드

설정은 `.config`에 저장되고 항목의 정의는 `Kconfig` 파일에 있다.

| 값 | 뜻 |
| --- | --- |
| `y` | 커널 이미지에 포함 |
| `m` | 모듈로 빌드 |
| 설정 없음 | 빌드하지 않음 |

같은 버전이라도 설정이 다르면 들어 있는 코드가 다르다. Ubuntu에서 지금 커널의 설정은 이렇게 본다.

```bash
grep -E 'CONFIG_(USER_NS|NET_NS|KASAN|RANDOMIZE_BASE)[= ]' /boot/config-$(uname -r)
```

빌드 명령은 두 개다. 시험용 커널은 설치하지 않고 QEMU로 띄우면 원래 시스템에 영향이 없다.

```bash
make defconfig
```

```bash
make -j$(nproc)
```

결과물 중 `vmlinux`는 분석과 디버깅에 쓰는 ELF 파일이고, `arch/x86/boot/bzImage`는 부팅용 압축 이미지다.

## 3. 부팅 {#ch3}

부팅은 펌웨어, 부트로더, 커널, 첫 사용자 프로세스 순서로 진행된다.

펌웨어(UEFI 또는 BIOS)가 메모리와 기본 장치를 초기화하고 부트로더를 실행한다. Ubuntu는 보통 GRUB을 쓴다. GRUB은 커널 이미지(`/boot/vmlinuz-버전`)와 initramfs(`/boot/initrd.img-버전`)를 메모리에 올리고 커널 명령줄을 넘긴다. 명령줄은 `/proc/cmdline`에 남아 있다.

보안 부팅을 켜면 펌웨어가 부트로더를, 부트로더가 커널을, 커널이 모듈의 서명을 확인한다.

커널 이미지 앞부분에는 압축을 푸는 코드가 있는데, 이때 커널을 올릴 위치를 무작위로 고른다. 이게 KASLR이다. 부팅할 때마다 커널 함수의 주소가 달라져서 주소를 미리 알고 공격하기 어려워진다.

### start_kernel

CPU별 초기화가 끝나면 `init/main.c`의 `start_kernel()`로 들어온다. 여기서 초기화 함수 약 100개를 순서대로 부른다.

```c
void start_kernel(void)
{
        ...
        local_irq_disable();        /* 아직 인터럽트를 처리할 수 없다 */
        ...
        setup_arch(&command_line);  /* CPU 구조별 설정, 메모리 지도 파악 */
        early_security_init();
        ...
        trap_init();                /* 예외 처리기 등록 */
        mm_core_init();             /* 메모리 할당기 */
        ...
        sched_init();               /* 스케줄러 */
        ...
        rcu_init();
        early_irq_init();
        timers_init();
        softirq_init();
        timekeeping_init();
        ...
        local_irq_enable();         /* 이제 인터럽트를 받는다 */
        ...
        console_init();
        ...
        cred_init();                /* 자격 증명 */
        fork_init();                /* 프로세스 생성 */
        uts_ns_init();
        security_init();            /* LSM */
        net_ns_init();              /* 최초의 network namespace */
        vfs_caches_init();          /* 파일 시스템 공통 계층 */
        signals_init();
        proc_root_init();           /* /proc */
        cgroup_init();
        ...
        rest_init();
}
```

인터럽트는 `timers_init()`과 `softirq_init()`이 끝난 뒤에 켠다. 켜는 순간 타이머 인터럽트가 들어올 수 있어서 처리할 준비가 먼저 돼 있어야 한다. `cred_init()`과 `security_init()`도 첫 사용자 프로세스가 생기기 전에 끝난다.

최초의 user namespace는 `init_user_ns`, 최초의 network namespace는 `init_net`이라는 전역 변수다. `capable()`은 `init_user_ns`를 기준으로 권한을 검사한다.

### PID 0, 1, 2

`start_kernel()`을 실행하던 흐름이 PID 0인 idle 태스크가 되고, `rest_init()`에서 1번과 2번을 만든다.

```c
static noinline void __ref __noreturn rest_init(void)
{
        ...
        /* init이 1번을 받도록 먼저 만든다 */
        pid = user_mode_thread(kernel_init, NULL, CLONE_FS);
        ...
        pid = kernel_thread(kthreadd, NULL, NULL, CLONE_FS | CLONE_FILES);
        ...
        cpu_startup_entry(CPUHP_ONLINE);   /* 0번은 idle 루프로 */
}
```

| PID | 이름 | 역할 |
| --- | --- | --- |
| 0 | swapper(idle) | 실행할 것이 없을 때 CPU를 쉬게 한다. `ps`에는 안 보인다 |
| 1 | init | 첫 번째 사용자 프로세스. Ubuntu에서는 systemd |
| 2 | kthreadd | 모든 커널 스레드의 부모 |

`kernel_init`은 사용자 프로그램으로 넘어가기 전에 드라이버와 서브시스템의 초기화 함수를 부른다. `module_init()`, `subsys_initcall()` 같은 매크로로 등록된 함수들이고, 등급 순서대로 실행된다.

```c
static const char *initcall_level_names[] __initdata = {
        "pure", "core", "postcore", "arch",
        "subsys", "fs", "device", "late",
};
```

초기화가 끝나면 부팅 때만 쓰는 메모리를 해제하고 init을 실행한다.

```c
free_initmem();          /* __init 표시가 붙은 코드와 데이터를 버린다 */
mark_readonly();         /* 커널 코드와 상수를 읽기 전용으로 */
...
if (!try_to_run_init_process("/sbin/init") ||
    !try_to_run_init_process("/etc/init") ||
    !try_to_run_init_process("/bin/init") ||
    !try_to_run_init_process("/bin/sh"))
        return 0;

panic("No working init found.  Try passing init= option to kernel. ...");
```

`__init`이 붙은 함수는 `free_initmem()`에서 메모리가 해제되므로 부팅 뒤에 부르면 안 된다.

실제로는 이보다 앞서 initramfs의 `/init`이나 명령줄의 `init=`을 먼저 시도한다. `init=/bin/sh`를 주면 셸이 PID 1로 뜨기 때문에, 부트로더를 만질 수 있는 사람은 비밀번호 없이 관리자 셸을 얻을 수 있다. 디스크 암호화와 부트로더 보호가 필요한 이유다.

### initramfs

루트 파일 시스템이 암호화된 디스크나 RAID에 있으면 그걸 여는 드라이버와 프로그램이 먼저 있어야 한다. initramfs는 그것들을 담아 메모리에 먼저 올리는 작은 파일 시스템이다. 진짜 루트를 마운트한 다음 그쪽 init으로 넘긴다. 필요한 드라이버가 커널에 내장돼 있고 암호화나 LVM을 쓰지 않으면 없어도 부팅할 수 있다.

### 명령

```bash
sudo dmesg | head -40
```

```bash
cat /proc/cmdline
```

1번과 2번의 부모 PID는 0으로 나온다.

```bash
ps -p 1,2 -o pid,ppid,comm
```

## 4. 시스템 콜 {#ch4}

시스템 콜은 사용자 프로그램이 커널에 요청하는 입구다. x86-64에는 약 380개가 있고 번호로 구분한다. 사용자가 정한 값이 커널로 들어오는 곳이라 권한 검사와 입력 검사가 여기서 시작된다.

`printf()`는 시스템 콜이 아니다. 라이브러리가 버퍼에 모았다가 `write`를 부른다. 라이브러리에 함수가 없는 시스템 콜은 `syscall()`에 번호를 넘겨 부른다.

```c
#define _GNU_SOURCE
#include <stdio.h>
#include <unistd.h>
#include <errno.h>
#include <string.h>
#include <sys/syscall.h>

int main(void)
{
    long pid = syscall(SYS_getpid);
    printf("getpid: %ld %d\n", pid, getpid());

    long rc = syscall(SYS_write, 1, (void *)1, 4);
    printf("bad pointer: rc=%ld errno=%s\n", rc, strerror(errno));

    rc = syscall(9999);
    printf("bad number: rc=%ld errno=%s\n", rc, strerror(errno));
    return 0;
}
```

6.18.44에서의 실행 결과:

```
getpid: 30562 30562
bad pointer: rc=-1 errno=Bad address
bad number: rc=-1 errno=Function not implemented
```

잘못된 주소를 넘기면 `EFAULT`, 없는 번호를 부르면 `ENOSYS`가 나온다.

### 레지스터

| 레지스터 | 내용 |
| --- | --- |
| `rax` | 시스템 콜 번호. 돌아올 때는 결과값 |
| `rdi`, `rsi`, `rdx`, `r10`, `r8`, `r9` | 첫 번째부터 여섯 번째 인자 |
| `rcx` | `syscall` 명령이 돌아갈 주소를 저장하며 덮어쓴다 |
| `r11` | `syscall` 명령이 플래그를 저장하며 덮어쓴다 |

일반 함수 호출은 네 번째 인자를 `rcx`에 넣지만 시스템 콜은 `r10`에 넣는다. `syscall` 명령이 `rcx`를 돌아갈 주소로 덮어쓰기 때문이다. 셸코드를 짤 때 주의할 부분이다.

번호는 CPU 구조마다 다르다. x86-64에서 `read`는 0, `sethostname`은 170이고 표는 `arch/x86/entry/syscalls/syscall_64.tbl`에 있다.

### 진입 과정

`syscall`을 실행하면 링 0으로 바뀌면서 `entry_SYSCALL_64`로 점프한다.

```
SYM_CODE_START(entry_SYSCALL_64)
    swapgs                                  /* 커널용 GS로 바꾼다 */
    movq  %rsp, PER_CPU_VAR(cpu_tss_rw + TSS_sp2)
    SWITCH_TO_KERNEL_CR3 scratch_reg=%rsp   /* 커널 페이지 테이블로 */
    movq  PER_CPU_VAR(cpu_current_top_of_stack), %rsp  /* 커널 스택으로 */

    pushq $__USER_DS                        /* 사용자 레지스터를 저장 */
    pushq PER_CPU_VAR(cpu_tss_rw + TSS_sp2)
    pushq %r11
    pushq $__USER_CS
    pushq %rcx
    pushq %rax
    PUSH_AND_CLEAR_REGS rax=$-ENOSYS
    ...
    call  do_syscall_64
```

- 스택을 스레드별 커널 스택으로 바꾼다. 사용자는 `rsp`에 아무 값이나 넣을 수 있어서, 그대로 쓰면 커널이 공격자가 정한 주소에 데이터를 쓰게 된다.
- KPTI(Meltdown 대책)가 켜져 있으면 페이지 테이블도 커널용으로 바꾼다.
- 레지스터를 `struct pt_regs` 형태로 저장하고 지운다. 사용자가 넣은 값이 커널의 추측 실행에 영향을 주지 않게 하려는 것이다.

그다음 `do_syscall_64()`에서 번호에 맞는 함수를 부른다.

```c
__visible noinstr bool do_syscall_64(struct pt_regs *regs, int nr)
{
        add_random_kstack_offset();
        nr = syscall_enter_from_user_mode(regs, nr);
        ...
        if (!do_syscall_x64(regs, nr) && !do_syscall_x32(regs, nr) && nr != -1) {
                /* Invalid system call, but still a system call. */
                regs->ax = __x64_sys_ni_syscall(regs);
        }
        ...
        syscall_exit_to_user_mode(regs);
        ...
}
```

`add_random_kstack_offset()`은 시스템 콜마다 커널 스택 위치를 조금씩 바꾼다. strace와 seccomp는 `syscall_enter_from_user_mode()`에서 동작한다. seccomp에 막힌 시스템 콜은 본체까지 가지 못한다.

번호 범위는 이렇게 검사한다.

```c
unsigned int unr = nr;

if (likely(unr < NR_syscalls)) {
        unr = array_index_nospec(unr, NR_syscalls);
        regs->ax = x64_sys_call(regs, unr);
        return true;
}
```

음수를 부호 없는 수로 바꾸면 큰 수가 되므로 비교 한 번으로 양쪽 범위를 다 막는다. `array_index_nospec()`은 Spectre 대책이다.

### sethostname 코드

`hostname` 명령으로 이름을 바꾸면 이 함수가 실행된다.

```c
SYSCALL_DEFINE2(sethostname, char __user *, name, int, len)
{
        int errno;
        char tmp[__NEW_UTS_LEN];

        if (!ns_capable(current->nsproxy->uts_ns->user_ns, CAP_SYS_ADMIN))
                return -EPERM;

        if (len < 0 || len > __NEW_UTS_LEN)
                return -EINVAL;
        errno = -EFAULT;
        if (!copy_from_user(tmp, name, len)) {
                struct new_utsname *u;

                add_device_randomness(tmp, len);
                down_write(&uts_sem);
                u = utsname();
                memcpy(u->nodename, tmp, len);
                memset(u->nodename + len, 0, sizeof(u->nodename) - len);
                errno = 0;
                uts_proc_notify(UTS_PROC_HOSTNAME);
                up_write(&uts_sem);
        }
        return errno;
}
```

권한 검사, 길이 검사, 사용자 메모리 복사, 잠금, 변경, 결과 반환 순서다. 길이 검사가 복사보다 뒤에 있으면 이미 버퍼를 넘어 쓴 뒤라 의미가 없다. 권한 검사가 빠지면 일반 사용자가 값을 바꿀 수 있고, 잠금이 빠지면 경쟁 상태가 된다.

여기서 권한은 `current->nsproxy->uts_ns->user_ns`, 즉 현재 UTS namespace를 소유한 user namespace를 기준으로 검사한다.

### 사용자 포인터

- 커널 주소일 수 있다. `access_ok()`로 사용자 공간 범위인지 확인한다.
- 연결되지 않은 주소일 수 있다. `copy_from_user()`는 폴트가 나도 죽지 않고 복사하지 못한 바이트 수를 돌려준다. 0이 아니면 `-EFAULT`를 돌려준다.
- 읽는 사이에 값이 바뀔 수 있다. 다른 스레드가 메모리를 바꾸면 검사한 값과 쓰는 값이 달라진다. 이중 읽기(double fetch)라고 하고 TOCTOU의 한 종류다.

```c
/* 잘못된 예: 길이를 두 번 읽는다 */
if (get_user(len, &uarg->len) || len > MAX)
        return -EINVAL;
if (copy_from_user(buf, uarg, sizeof(*uarg)))
        return -EFAULT;
memcpy(dst, src, buf->len);     /* 검사한 len과 다를 수 있다 */
```

구조체를 한 번만 복사해서 그 사본을 검사하고 쓰면 막을 수 있다.

### 복귀와 vDSO

사용자 모드로 돌아가기 전에 `syscall_exit_to_user_mode()`에서 밀린 일을 처리한다. 스케줄러를 부르거나 시그널을 처리하는 곳이 여기다.

`clock_gettime()`처럼 자주 부르는 함수는 커널이 코드와 값을 프로세스의 주소 공간에 읽기 전용으로 붙여 둔다. 이게 vDSO다. 커널에 들어가지 않으므로 strace에 안 보일 때가 많다.

### 명령

`hostname`이 부르는 시스템 콜을 본다. `unshare`가 같은 프로세스에서 `exec`를 하기 때문에 `-f`는 없어도 된다.

```bash
strace -e trace=sethostname unshare -Uru hostname testns
```

시스템 콜별 횟수와 시간:

```bash
strace -c ls /usr/bin > /dev/null
```

## 5. 프로세스와 스레드 {#ch5}

커널에서는 프로세스와 스레드가 모두 `struct task_struct`다. 메모리나 파일 같은 자원을 공유하는지만 다르다.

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

자원은 대부분 포인터로 연결된다. 두 태스크가 같은 `mm`을 가리키면 메모리를 공유하는 것이고, 같은 `nsproxy`를 가리키면 같은 namespace 묶음을 쓰는 것이다. 코드에 나오는 `current`는 지금 이 CPU에서 실행 중인 태스크다.

user namespace는 `nsproxy`가 아니라 `cred`에 있다. 그래서 user namespace에 들어가도 `files`는 그대로 남아 전에 연 소켓을 계속 쓸 수 있다. 그 소켓이 속한 network namespace도 바뀌지 않는다.

### PID와 TGID

| 사용자 공간의 말 | 커널의 필드 | 얻는 방법 |
| --- | --- | --- |
| 프로세스 ID | `tgid` | `getpid()` |
| 스레드 ID | `pid` | `gettid()` |

커널의 `pid`는 스레드마다 다르고, 사용자가 보는 프로세스 ID는 `tgid`다. 스레드 세 개짜리 프로세스는 `task_struct`가 세 개, `tgid`는 하나다.

PID namespace를 쓰면 태스크 하나가 층마다 다른 번호를 가진다.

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

컨테이너 안에서 1번인 프로세스가 호스트에서 다른 번호로 보이는 건 `numbers[]`에 층별 번호가 따로 있기 때문이다.

### fork와 clone

`fork`, `vfork`, `clone`, `clone3`는 모두 `kernel_clone()`으로 간다.

```c
SYSCALL_DEFINE0(fork)
{
        struct kernel_clone_args args = {
                .exit_signal = SIGCHLD,
        };
        return kernel_clone(&args);
}
```

`copy_process()`가 플래그를 보고 자원을 복사할지 공유할지 정한다.

| 플래그 | 켜면 | 끄면 |
| --- | --- | --- |
| `CLONE_VM` | 주소 공간을 공유 | 복사(COW) |
| `CLONE_FILES` | 파일 표를 공유 | 표를 복사 |
| `CLONE_FS` | 현재 디렉터리와 루트를 공유 | 복사 |
| `CLONE_SIGHAND` | 시그널 처리기를 공유 | 복사 |
| `CLONE_THREAD` | 같은 스레드 그룹 | 새 프로세스 |
| `CLONE_NEWUSER`, `CLONE_NEWNET` 등 | 새 namespace를 만든다 | 부모의 것을 쓴다 |

`pthread_create()`는 위의 다섯 개를 모두 켠 `clone`이다.

파일 표를 복사해도 각 칸이 가리키는 `struct file`은 부모와 자식이 공유한다. 그래서 부모가 연 파일을 자식도 쓰고, 읽기 위치도 같이 움직인다. 열린 파일은 유닉스 소켓으로 다른 프로세스에 넘길 수도 있다.

### 쓰기 시 복사(COW)

`fork`는 메모리를 바로 복사하지 않고 페이지 테이블만 복사한 뒤 양쪽을 읽기 전용으로 바꾼다. 한쪽이 쓰려고 하면 폴트가 나고 그 페이지만 복사한다. 자식이 곧바로 `execve`를 하면 주소 공간을 버리므로 미리 복사할 필요가 없다.

페이지 1,000개로 폴트 횟수를 세는 코드다(헤더 생략).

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

6.18.44에서의 실행 결과:

```
first write: 1000 faults
child read: 0 faults, child write: 1000 faults
parent still sees 1
```

처음 쓸 때 페이지마다 폴트가 났으니 할당만으로는 물리 메모리가 붙지 않는다. 자식이 읽을 때는 폴트가 없고, 쓸 때 페이지마다 복사가 일어났다.

Dirty COW(CVE-2016-5195)는 이 COW 처리의 경쟁 상태를 이용해 읽기 전용 파일을 일반 사용자가 바꿀 수 있었던 취약점이다.

### execve

`execve()`는 새 프로세스를 만들지 않고 현재 프로세스의 프로그램을 바꾼다. PID는 그대로고 주소 공간은 새로 만든다. 파일이 `\x7fELF`로 시작하면 ELF, `#!`로 시작하면 스크립트로 처리한다.

setuid 비트가 있는 파일을 실행하면 유효 UID가 파일 소유자로 바뀐다. `sudo`와 `passwd`가 이 방식이다. 커널은 `bprm_execve()`에서 새 자격 증명을 준비한다.

열린 파일(`O_CLOEXEC` 제외), namespace, cgroup, seccomp 필터는 `execve` 뒤에도 유지된다. `unshare`로 실행한 명령이 새 namespace 안에서 도는 것도 이 때문이다.

### 상태와 종료

| 상태 | `ps` 표시 | 뜻 |
| --- | --- | --- |
| `TASK_RUNNING` | R | 실행 중이거나 CPU를 기다린다 |
| `TASK_INTERRUPTIBLE` | S | 사건을 기다린다. 시그널로도 깨어난다 |
| `TASK_UNINTERRUPTIBLE` | D | 사건을 기다린다. 시그널로 깨어나지 않는다 |
| `TASK_KILLABLE` | D | 위와 같지만 종료 시그널에는 깨어난다 |
| `__TASK_STOPPED` | T | `SIGSTOP` 등으로 멈췄다 |
| `EXIT_ZOMBIE` | Z | 끝났지만 부모가 결과를 가져가지 않았다 |

실행 중인 것과 CPU를 기다리는 것이 둘 다 `TASK_RUNNING`이다. `kill -9`로 안 죽는 프로세스는 대개 D 상태로, 디스크나 네트워크 파일 시스템을 기다리는 경우가 많다.

종료할 때는 `do_exit()`에서 자원을 순서대로 내려놓는다.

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

참조 횟수를 줄이는 것이라, 다른 태스크가 쓰고 있는 namespace는 남고 마지막 사용자가 없어지면 해제된다.

부모가 `wait()`로 종료 코드를 가져갈 때까지 `task_struct`가 남아 있는 상태가 좀비다. 부모가 먼저 죽으면 PID 1이나 subreaper가 넘겨받는다.

PID는 재사용되기 때문에 번호로 시그널을 보내면 다른 프로세스에 갈 수 있다. pidfd는 특정 프로세스를 가리키는 파일 디스크립터라 이 문제가 없다. `pidfd_open()`으로 얻는다.

### 명령

```bash
ps -eLo pid,tid,comm | awk '$1 != $2' | head
```

```bash
grep -E 'Name|^Pid|Tgid|NSpid|Threads|Cap' /proc/self/status
```

`--mount-proc`을 쓰면 안쪽 번호만 보이고, 바깥 셸에서 같은 프로세스를 보면 `NSpid`가 두 개 나온다.

```bash
unshare -Urpf --mount-proc sh -c 'grep NSpid /proc/self/status'
```

## 6. 스케줄러 {#ch6}

스케줄러는 실행할 수 있는 태스크 중 다음에 CPU를 쓸 것을 고른다. 공평함, 반응 속도, 처리량을 같이 맞춰야 한다. 자주 바꾸면 반응은 빨라지지만 전환 비용이 늘어난다.

클래스가 여러 개 있고, 위 클래스에 실행할 태스크가 있으면 아래 클래스는 기다린다. 6.18 기준 순서다.

| 순서 | 클래스 | 용도 |
| --- | --- | --- |
| 1 | stop | CPU를 멈춰야 하는 커널 내부 작업 |
| 2 | dl | `SCHED_DEADLINE`. 주기와 마감이 정해진 작업 |
| 3 | rt | `SCHED_FIFO`, `SCHED_RR`. 고정 우선순위 실시간 작업 |
| 4 | fair | `SCHED_NORMAL`, `SCHED_BATCH`. 거의 모든 일반 프로그램 |
| 5 | ext | `SCHED_EXT`. BPF로 작성한 사용자 정의 스케줄러 |
| 6 | idle | 실행할 것이 없을 때 |

실시간 태스크가 무한 루프를 돌면 일반 태스크가 굶을 수 있어서 `CAP_SYS_NICE`나 별도 제한값이 있어야 쓸 수 있다.

### nice와 vruntime

nice는 -20(가장 중요)부터 19까지고, 커널은 이걸 가중치로 바꾼다.

```c
const int sched_prio_to_weight[40] = {
 /* -20 */     88761,     71755,     56483,     46273,     36291,
 /* -15 */     29154,     23254,     18705,     14949,     11916,
 /* -10 */      9548,      7620,      6100,      4904,      3906,
 /*  -5 */      3121,      2501,      1991,      1586,      1277,
 /*   0 */      1024,       820,       655,       526,       423,
 /*   5 */       335,       272,       215,       172,       137,
 /*  10 */       110,        87,        70,        56,        45,
 /*  15 */        36,        29,        23,        18,        15,
};
```

한 단계에 약 1.25배 차이가 난다. nice 0과 5가 CPU 하나를 나누면 1024 대 335라서 약 75%와 25%다.

vruntime은 실제 실행 시간을 가중치로 보정한 값이다.

```
vruntime 증가량 = 실제 실행 시간 × 1024 / 가중치
```

3ms를 실행했을 때 nice 0은 3ms, nice 5는 약 9.2ms가 늘어난다. vruntime을 비슷하게 맞추면 가중치대로 CPU가 나뉜다.

### EEVDF

6.6부터 일반 태스크는 CFS 대신 EEVDF로 고른다. 평균 vruntime보다 많이 쓰지 않은 태스크만 후보가 되고, 그중 가상 마감이 가장 빠른 것을 실행한다.

```c
static bool update_deadline(struct cfs_rq *cfs_rq, struct sched_entity *se)
{
        if (vruntime_cmp(se->vruntime, "<", se->deadline))
                return false;

        if (!se->custom_slice)
                se->slice = sysctl_sched_base_slice;

        /* EEVDF: vd_i = ve_i + r_i / w_i */
        se->deadline = se->vruntime + calc_delta_fair(se->slice, se);
        ...
        /* The task has consumed its request, reschedule. */
        return true;
}
```

`slice`는 한 번에 요청하는 시간이다. 기준값은 0.7ms이고 CPU 수에 따라 커진다. slice가 짧으면 마감이 빨라져 더 자주 실행된다. CPU를 받는 양은 가중치가, 반응 속도는 slice가 정한다.

가중치가 같은 A, B, C의 vruntime이 10, 12, 17이면 평균이 13이라 C는 빠진다. slice가 A는 6, B는 3이면 마감이 16과 15라서 B가 먼저다. B의 slice가 5였다면 마감이 17이 되어 A가 먼저 실행된다.

### 태스크가 바뀌는 시점

디스크나 잠금을 기다릴 때는 스스로 `schedule()`을 부른다. slice를 다 썼거나 먼저 실행할 태스크가 깨어나면 선점된다. 인터럽트 처리기에서는 표시만 해 두고, 사용자 모드로 돌아갈 때나 선점할 수 있는 지점에서 실제로 바뀐다. 스핀락을 잡은 동안에는 선점되지 않는다.

`__schedule()`은 실행 대기열을 잠그고, `pick_next_task()`로 다음 태스크를 고르고, `context_switch()`로 주소 공간, 레지스터, 커널 스택을 바꾼다. 같은 프로세스의 스레드끼리는 주소 공간을 안 바꿔도 된다. 전환 비용은 레지스터 저장보다 캐시와 TLB가 다시 채워지는 쪽이 크다.

실행 대기열은 CPU마다 있고 커널이 주기적으로 부하를 맞춘다. `taskset`으로 CPU를 고정할 수 있다. 두 스레드를 CPU 하나에 고정하면 두 CPU가 동시에 접근해야 나는 결함은 재현되지 않고, 선점으로 생기는 결함은 나타날 수 있다.

### 명령

같은 CPU에 nice가 다른 작업 두 개를 올리면 `top`에서 대략 75 대 25로 나뉜다.

```bash
taskset -c 0 timeout 30 sh -c 'while :; do :; done' &
taskset -c 0 nice -n 5 timeout 30 sh -c 'while :; do :; done' &
```

```bash
top -d 2
```

전환 횟수(자발적, 비자발적):

```bash
grep ctxt /proc/self/status
```

## 7. 인터럽트와 지연 처리 {#ch7}

장치에 일이 생겼는지 CPU가 계속 확인하는 방식이 폴링이고, 장치가 신호를 보내는 방식이 인터럽트다. 패킷이 아주 많이 오면 매번 인터럽트를 받는 비용이 커지므로, 네트워크 스택은 첫 패킷만 인터럽트로 받고 그 뒤는 폴링으로 가져온다. 이게 NAPI다.

| 종류 | 원인 | 예 | 현재 태스크와의 관계 |
| --- | --- | --- | --- |
| 예외 | 실행한 명령 | 페이지 폴트, 0으로 나누기 | 관련 있음 |
| 하드웨어 인터럽트 | 장치 | 네트워크 카드, 타이머 | 대개 관련 없음 |
| 시스템 콜 | `syscall` 명령 | `read`, `write` | 관련 있음 |

x86은 256칸짜리 IDT에 번호별 처리기를 등록해 둔다. 페이지 폴트는 14번이다.

### 인터럽트 문맥의 제약

인터럽트 처리기는 잠들 수 없다. 태스크가 아니라서 나중에 이어서 실행할 방법이 없다. `mutex`, `GFP_KERNEL` 할당, `copy_from_user()`를 쓰면 안 되고, 메모리가 필요하면 `GFP_ATOMIC`을 쓴다.

`current`도 믿을 수 없다. 우연히 그때 실행 중이던 태스크일 뿐이다. 워크큐도 마찬가지로, 워크큐 함수 안에서 `capable(CAP_NET_ADMIN)`을 부르면 kworker의 권한을 검사하게 되고 kworker는 root라 대개 통과한다. 권한은 요청을 받은 시점에 검사하거나 그때의 자격 증명을 저장해 두고 써야 한다.

### 아래쪽 절반

인터럽트 처리기(위쪽 절반)에서는 급한 일만 하고 나머지는 아래쪽 절반으로 미룬다.

| 방법 | 실행되는 곳 | 잠들 수 있는가 | 쓰는 곳 |
| --- | --- | --- | --- |
| softirq | 인터럽트가 끝난 직후 또는 ksoftirqd | 불가 | 네트워크, 타이머, RCU |
| tasklet | softirq 위 | 불가 | 오래된 드라이버. 새 코드에는 권하지 않음 |
| workqueue | 커널 스레드(kworker) | 가능 | 시간이 걸리거나 잠들 수 있는 일 |
| 스레드 인터럽트 | 전용 커널 스레드 | 가능 | 느린 버스에 연결된 장치 |

softirq는 종류가 고정돼 있고 앞에 있는 것부터 처리한다.

```c
enum
{
        HI_SOFTIRQ=0,
        TIMER_SOFTIRQ,
        NET_TX_SOFTIRQ,
        NET_RX_SOFTIRQ,
        BLOCK_SOFTIRQ,
        IRQ_POLL_SOFTIRQ,
        TASKLET_SOFTIRQ,
        SCHED_SOFTIRQ,
        HRTIMER_SOFTIRQ,
        RCU_SOFTIRQ,    /* Preferable RCU should always be the last softirq */

        NR_SOFTIRQS
};
```

같은 softirq가 여러 CPU에서 동시에 돌 수 있어 CPU별 자료나 잠금이 필요하다. 일이 밀리면 `ksoftirqd/0` 같은 커널 스레드가 처리한다.

workqueue는 `kworker`가 프로세스 문맥에서 실행하므로 잠들 수 있다.

```c
static void my_work_fn(struct work_struct *work)
{
        /* 여기서는 mutex를 잡거나 GFP_KERNEL로 할당해도 된다 */
}

static DECLARE_WORK(my_work, my_work_fn);

/* 인터럽트 처리기 등에서 */
schedule_work(&my_work);
```

user namespace 해제도 workqueue로 한다. `create_user_ns()`에서 `INIT_WORK(&ns->work, free_user_ns)`로 준비해 둔다.

일을 큐에 넣은 뒤 객체를 해제하면, 나중에 kworker가 해제된 객체를 쓰게 된다. 해제 후 사용(use-after-free)이다. 객체를 없애기 전에 `cancel_work_sync()`로 취소하고 실행 중인 것이 끝나기를 기다려야 한다.

### 시계

- jiffies: 타이머 틱마다 1씩 늘어난다. 초당 횟수는 `CONFIG_HZ`(보통 250이나 1000)다.
- hrtimer: 나노초 단위 타이머. `nanosleep()`이 쓴다.
- clocksource: 실제 시각을 읽는 하드웨어. x86은 보통 TSC다.

`CLOCK_REALTIME`은 관리자가 바꿀 수 있어 뒤로 갈 수 있고, `CLOCK_MONOTONIC`은 뒤로 가지 않는다. time namespace는 `CLOCK_MONOTONIC`과 `CLOCK_BOOTTIME`만 나눈다.

### 명령

```bash
cat /proc/interrupts | head -20
```

네트워크를 쓰면 `NET_RX`가 늘어난다.

```bash
watch -n1 cat /proc/softirqs
```

## 8. 동기화 {#ch8}

여러 CPU가 같은 데이터를 동시에 건드리면 결과가 실행 순서에 따라 달라진다. 이걸 경쟁 상태라고 한다.

`count++`도 읽기, 더하기, 쓰기로 나뉜다. 두 스레드가 100만 번씩 더하는 코드의 핵심 부분이다.

```c
static volatile long plain;
static atomic_long safe;

static void *work(void *arg)
{
    for (int i = 0; i < 1000000; i++) {
        plain++;
        atomic_fetch_add(&safe, 1);
    }
    return NULL;
}
```

6.18.44, CPU 4개에서 두 번 실행한 결과:

```
plain=1473228 atomic=2000000
plain=1598251 atomic=2000000
```

`plain`은 200만이 안 되고 실행할 때마다 다르다. 커널의 참조 횟수가 이렇게 틀리면 쓰고 있는 객체가 해제될 수 있다.

동시에 접근하는 상대는 다른 CPU의 코드, 같은 CPU에 들어온 인터럽트나 softirq, 선점한 태스크, 내가 잠든 사이에 실행된 태스크다. 무엇을 막아야 하는지에 따라 쓰는 도구가 달라진다.

### 참조 횟수

객체를 쓰기 시작하면 1을 더하고, 다 쓰면 1을 빼고, 0이 되면 해제한다. 예전처럼 `atomic_t`를 쓰면 계속 더해서 0으로 넘치게 만들 수 있었다. `refcount_t`는 한계에 가까워지면 값을 고정하고 경고를 남긴다. 메모리는 새지만 해제 후 사용으로 이어지지는 않는다.

### 잠금

| 도구 | 기다리는 방식 | 잡은 채 잠들기 | 인터럽트 문맥 |
| --- | --- | --- | --- |
| `spinlock_t` | 돈다 | 불가 | 가능(변형 필요) |
| `struct mutex` | 잠든다 | 가능 | 불가 |
| `struct rw_semaphore` | 잠든다. 읽기는 여럿, 쓰기는 하나 | 가능 | 불가 |
| `seqlock_t` | 읽는 쪽이 다시 시도한다 | 쓰는 쪽 불가 | 가능 |
| RCU | 읽는 쪽이 기다리지 않는다 | 읽는 쪽 불가 | 읽기 가능 |

스핀락은 풀릴 때까지 돌면서 기다리고, 뮤텍스는 잠들어서 기다린다. 스핀락을 잡은 채 `copy_from_user()`를 부르면 안 된다. 페이지가 메모리에 없으면 잠들 수 있기 때문이다.

`sethostname`의 `down_write(&uts_sem)`은 읽기/쓰기 세마포어의 쓰기 잠금이다. 이름을 바꾸는 동안 읽는 쪽이 기다리므로 절반만 바뀐 이름을 볼 일이 없다.

프로세스 문맥과 인터럽트 처리기가 같은 스핀락을 쓰면, 잠금을 잡은 상태에서 같은 CPU에 인터럽트가 들어와 멈출 수 있다. `spin_lock_irqsave()`는 그동안 인터럽트를 꺼서 막는다.

두 태스크가 잠금을 반대 순서로 잡으면 교착 상태가 된다.

```
CPU 0                  CPU 1
lock(A)                lock(B)
lock(B)  /* 기다림 */   lock(A)  /* 기다림 */
```

`CONFIG_PROVE_LOCKING`을 켜면 lockdep이 잠금 순서를 기록하고, 실제로 멈추지 않아도 순서가 뒤바뀌면 경고한다.

검사와 변경은 같은 잠금 안에서 해야 한다. 검사만 밖에서 하면 잠금을 얻는 사이에 대상이나 소유자가 바뀔 수 있다.

### RCU

라우팅 표나 자격 증명처럼 많이 읽고 드물게 바꾸는 데이터에 쓴다. 읽는 쪽은 잠금을 기다리지 않는다. 바꾸는 쪽은 사본을 고쳐 포인터를 교체하고, 이전부터 읽던 쪽이 끝날 때까지(유예 기간) 기다린 다음 옛것을 해제한다.

```c
/* 읽는 쪽 */
rcu_read_lock();
p = rcu_dereference(global_ptr);
if (p)
        use(p->value);
rcu_read_unlock();

/* 바꾸는 쪽 */
new = kmalloc(sizeof(*new), GFP_KERNEL);
*new = *old;
new->value = 42;
rcu_assign_pointer(global_ptr, new);
synchronize_rcu();      /* 유예 기간을 기다린다 */
kfree(old);
```

`synchronize_rcu()` 없이 바로 `kfree()`하면 읽고 있던 쪽이 해제된 메모리를 보게 된다. 읽는 쪽도 `rcu_read_unlock()` 뒤까지 쓰려면 그 전에 참조 횟수를 올려야 한다. 이미 0이 된 객체를 되살리면 안 되므로 `refcount_inc_not_zero()`를 쓴다.

`task_struct`의 `cred`도 RCU로 보호된다. 자격 증명은 직접 고치지 않고 사본을 만들어 `commit_creds()`로 교체한다.

### 메모리 순서

CPU와 컴파일러가 접근 순서를 바꿀 수 있어서, 데이터를 쓰고 준비 표시를 나중에 했어도 다른 CPU에는 표시가 먼저 보일 수 있다. 잠금 함수에는 순서 보장이 들어 있다. 잠금 없이 공유할 때는 `smp_store_release()`와 `smp_load_acquire()`, 또는 `rcu_assign_pointer()`와 `rcu_dereference()`를 짝으로 쓴다. `READ_ONCE()`와 `WRITE_ONCE()`만으로는 CPU 사이의 순서가 보장되지 않는다.

### 경쟁 상태와 취약점

검사와 사용 사이에 틈이 있는 형태가 많다.

```c
/* 스레드 1 */                      /* 스레드 2 */
if (obj->ready)
                                    obj->ready = 0;
                                    kfree(obj->buf);
        use(obj->buf);
```

틈은 보통 아주 짧지만, 그 사이에 사용자 메모리를 읽는 코드가 있으면 페이지 폴트 처리를 늦춰서 늘릴 수 있다. `userfaultfd`가 여기에 자주 쓰여서, 지금은 일반 사용자가 커널에서 난 폴트까지 처리하는 것을 기본으로 막는다.

### 명령

위의 카운터 코드를 완성해 CPU 하나에 고정했을 때와 비교한다. 하나에 고정하면 오차가 크게 줄지만, 읽기와 쓰기 사이에 선점될 수 있어 0이 된다는 보장은 없다.

```bash
gcc -O0 -pthread race.c -o race
```

```bash
./race; taskset -c 0 ./race
```

## 9. 물리 메모리 할당 {#ch9}

커널은 물리 메모리를 4KB 페이지로 관리한다. 페이지 단위는 버디 할당기가, 작은 객체는 슬랩 할당기가 나눠 준다.

페이지마다 64바이트짜리 `struct page`가 하나씩 있다. 메모리가 16GB면 이것만 256MB다. 여러 페이지를 묶어서 다루는 `struct folio`도 많이 나온다.

| 존 | 이유 |
| --- | --- |
| `ZONE_DMA` | 아래쪽 16MB만 접근할 수 있는 아주 오래된 장치용 |
| `ZONE_DMA32` | 32비트 주소만 쓰는 장치용. 4GB 아래 |
| `ZONE_NORMAL` | 나머지 일반 메모리 |
| `ZONE_MOVABLE` | 옮길 수 있는 페이지만 두는 영역. 메모리 제거나 큰 덩어리 확보에 쓴다 |

CPU 소켓이 여러 개면 소켓마다 가까운 메모리가 다르고, 이 단위를 NUMA 노드라고 한다. 커널은 되도록 가까운 노드에서 할당한다.

### 버디 할당기

연속된 페이지를 2의 거듭제곱 개수로 준다. order 0이 1페이지, order 3이 8페이지(32KB), 최대인 order 10이 1,024페이지(4MB)다. 작은 덩어리가 없으면 큰 것을 반으로 나눈다.

```
order 2:  [ 0 1 2 3 ]
            반으로 나눈다
order 1:  [ 0 1 ] [ 2 3 ]     2-3은 order 1 목록에 남긴다
            다시 나눈다
order 0:  [ 0 ] [ 1 ]         0을 주고, 1은 order 0 목록에 남긴다
```

해제할 때는 짝이 비어 있으면 합친다. 짝의 번호는 페이지 번호의 비트 하나를 뒤집으면 나온다.

빈 메모리가 많아도 흩어져 있으면 큰 덩어리를 못 준다(외부 단편화). 그래서 옮길 수 있는 페이지를 따로 모아 두고, 필요하면 페이지를 옮겨 빈 공간을 모은다(압축).

### GFP 플래그

메모리가 부족하면 커널이 다른 페이지를 내보내서 자리를 만드는데, 그러려면 잠들 수 있어야 한다. 잠들어도 되는지를 플래그로 알려 준다.

```c
#define GFP_ATOMIC      (__GFP_HIGH|__GFP_KSWAPD_RECLAIM)
#define GFP_KERNEL      (__GFP_RECLAIM | __GFP_IO | __GFP_FS)
#define GFP_KERNEL_ACCOUNT (GFP_KERNEL | __GFP_ACCOUNT)
```

| 플래그 | 잠들 수 있는가 | 쓰는 곳 |
| --- | --- | --- |
| `GFP_KERNEL` | 예 | 보통의 프로세스 문맥 |
| `GFP_ATOMIC` | 아니오. 비상용 메모리를 일부 쓸 수 있다 | 인터럽트, 스핀락을 잡은 상태 |
| `GFP_NOWAIT` | 아니오 | 실패해도 괜찮은 경우 |
| `GFP_KERNEL_ACCOUNT` | 예. 사용량을 cgroup에 기록한다 | 사용자의 요청으로 생기는 객체 |

스핀락을 잡은 채 `GFP_KERNEL`을 쓰는 버그는 평소에는 안 드러난다. 메모리가 충분하면 잠들지 않고, 부족할 때만 잠들기 때문이다.

사용자 요청으로 생기는 객체는 `GFP_KERNEL_ACCOUNT`로 사용량을 기록해야 cgroup 메모리 제한을 피해 가지 못한다. `kmalloc()`은 실패하면 `NULL`을 돌려주므로 확인해야 한다.

### 슬랩 할당기

페이지를 같은 크기의 칸으로 나눠 작은 객체를 담는다. 6.18에는 SLUB만 남아 있다.

- 캐시(`kmem_cache`): 같은 크기의 칸을 관리하는 단위
- 슬랩: 캐시가 가진 페이지 묶음
- 객체: 칸 하나

빈 칸 안에 다음 빈 칸의 주소를 적어 연결 리스트로 관리한다. 해제한 칸을 맨 앞에 붙이고 할당도 맨 앞에서 하므로, 방금 해제한 칸이 다음 할당에 바로 쓰이는 경우가 많다.

해제 후 사용 공격이 이 성질을 이용한다. 객체 A를 해제하고 포인터는 남겨 둔 상태에서 같은 크기의 객체 B를 할당하면 B가 A의 자리를 차지한다. 남은 포인터로 접근하면 B를 A로 알고 쓰게 된다. A의 함수 포인터 자리에 B의 내용을 넣을 수 있으면 실행 흐름까지 바꿀 수 있다.

### 전용 캐시와 kmalloc

`struct cred`는 `cred_jar`라는 전용 캐시를 쓴다. `kmalloc()`은 8, 16, 32, 64, 96, 128, 192, 256, 512, 1K, 2K 등 크기별 캐시 중 들어가는 가장 작은 것을 쓴다. 300바이트를 요청하면 512바이트 칸을 받아 212바이트가 남는다.

`kmalloc`은 여러 종류의 객체가 같은 캐시를 쓰기 때문에 위의 공격에 쓰이기 쉽다. 관련 방어 설정은 다음과 같다.

| 설정 | 하는 일 |
| --- | --- |
| `CONFIG_SLAB_FREELIST_RANDOM` | 빈 칸의 순서를 섞는다 |
| `CONFIG_SLAB_FREELIST_HARDENED` | 빈 칸 안의 다음 주소를 비밀값으로 가린다 |
| `CONFIG_RANDOM_KMALLOC_CACHES` | 같은 크기의 캐시를 여러 벌 두고 호출 위치에 따라 고른다 |
| `CONFIG_SLAB_BUCKETS` | 사용자가 크기와 내용을 정하는 할당을 따로 모은다 |
| `CONFIG_INIT_ON_ALLOC_DEFAULT_ON` | 할당할 때 0으로 채운다 |

결함을 없애는 게 아니라 공격 성공률을 낮추는 설정들이다.

### 할당 함수

- `kmalloc()`: 물리적으로 연속된 메모리. 초기화하지 않는다.
- `kzalloc()`: 0으로 채운다. 사용자에게 복사할 구조체에 쓰면 남아 있던 데이터가 새지 않는다.
- `vmalloc()`: 가상 주소만 연속이다. 큰 메모리에 쓴다.
- `kvmalloc()`: `kmalloc()`을 먼저 시도하고 안 되면 `vmalloc()`을 쓴다.

배열은 `kmalloc_array(n, size)`로 할당한다. `kmalloc(n * size)`는 곱셈이 넘치면 작은 크기만 할당돼 버퍼 넘침으로 이어진다.

### 명령

order별 빈 덩어리 개수. 왼쪽이 order 0이다.

```bash
cat /proc/buddyinfo
```

슬랩 캐시 목록:

```bash
sudo slabtop -o | head -20
```

```bash
sudo grep -E '^(cred|task_struct|kmalloc-)' /proc/slabinfo
```

`cred_jar`가 안 보이면 특성이 같은 다른 캐시와 합쳐졌을 수 있다. 합쳐지면 다른 종류의 객체와 슬랩을 같이 쓰게 된다.
