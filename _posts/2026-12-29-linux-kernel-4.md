---
title: "리눅스 커널 4장: 시스템 콜"
description: "시스템 콜은 사용자 프로그램이 커널에 일을 부탁하는 정해진 입구다."
date: 2026-12-29 09:04:00 +0900
cat: security
permalink: /security/4/
---

시스템 콜은 사용자 프로그램이 커널에 일을 부탁하는 정해진 입구다. x86-64 리눅스에는 약 380개가 있으며, 커널은 번호로 어떤 일인지 구분한다. 사용자가 조종할 수 있는 값이 커널로 들어오는 가장 큰 통로이므로 권한 검사와 입력 확인이 이곳에서 시작된다.

## 라이브러리 함수와 시스템 콜

`printf()`는 시스템 콜이 아니다. C 라이브러리 안에서 문자열을 만들고 버퍼에 모은 다음, 실제로 내보낼 때 `write` 시스템 콜을 부른다. `strlen()`처럼 커널이 전혀 필요 없는 함수도 있다. 반면 `write()`, `open()`, `fork()`라는 C 함수는 대응하는 시스템 콜을 감싼 얇은 포장이다.

C 라이브러리에 포장 함수가 없는 시스템 콜은 `syscall()`에 번호를 직접 넘겨 부를 수 있다.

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

리눅스 6.18.44에서 실행한 결과다.

```
getpid: 30562 30562
bad pointer: rc=-1 errno=Bad address
bad number: rc=-1 errno=Function not implemented
```

잘못된 주소 `1`을 넘겨도 프로그램이나 커널이 죽지 않고 `EFAULT`(Bad address)가 돌아왔다. 없는 번호를 부르면 `ENOSYS`(Function not implemented)다. 커널이 사용자가 준 값을 믿지 않고 확인하기 때문이다.

## 호출 규약

x86-64에서 사용자 프로그램은 레지스터에 값을 넣고 `syscall` 명령을 실행한다.

| 레지스터 | 내용 |
| --- | --- |
| `rax` | 시스템 콜 번호. 돌아올 때는 결과값 |
| `rdi`, `rsi`, `rdx`, `r10`, `r8`, `r9` | 첫 번째부터 여섯 번째 인자 |
| `rcx` | `syscall` 명령이 돌아갈 주소를 저장하며 덮어쓴다 |
| `r11` | `syscall` 명령이 플래그를 저장하며 덮어쓴다 |

일반 함수 호출은 네 번째 인자를 `rcx`에 넣지만, 시스템 콜은 `r10`에 넣는다. `syscall` 명령이 `rcx`를 덮어쓰기 때문이다. 셸코드를 작성할 때 자주 틀리는 부분이다.

번호는 CPU 구조마다 다르다. x86-64에서 `read`는 0, `sethostname`은 170이다. 표는 `arch/x86/entry/syscalls/syscall_64.tbl`에 있다.

## 커널로 들어가는 순간

`syscall` 명령을 실행하면 CPU는 링 0으로 바뀌고, 커널이 부팅할 때 등록해 둔 주소로 점프한다. 그곳이 `entry_SYSCALL_64`다.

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

여기서 세 가지 일이 일어난다.

첫째, **스택을 바꾼다.** 사용자 프로그램의 스택 포인터는 믿을 수 없다. 사용자가 `rsp`에 아무 값이나 넣고 `syscall`을 실행할 수 있기 때문이다. 스레드마다 커널 전용 스택이 따로 있다.

둘째, **페이지 테이블을 바꾼다.** Meltdown 취약점의 대책인 KPTI가 켜져 있으면, 사용자 모드에서 쓰는 페이지 테이블에는 커널 메모리가 거의 들어 있지 않다.

셋째, **레지스터를 저장하고 지운다.** 돌아갈 때 복원하려면 저장해야 한다. 지우는 이유는 사용자가 넣은 값이 커널 코드의 추측 실행에 영향을 주지 않게 하기 위해서다. 저장된 값들은 `struct pt_regs` 모양으로 커널 스택에 놓인다.

## 번호에서 함수로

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

`add_random_kstack_offset()`은 시스템 콜마다 커널 스택의 위치를 조금씩 흔든다. 스택의 배치를 예측하는 공격을 어렵게 하려는 것이다. `syscall_enter_from_user_mode()`에서는 추적기(strace)와 seccomp가 끼어들 기회를 얻는다. seccomp 필터는 이 지점에서 실행되어, 허용되지 않은 시스템 콜은 본체에 도달하지 못한다.

번호의 범위를 확인하는 부분도 볼 만하다.

```c
unsigned int unr = nr;

if (likely(unr < NR_syscalls)) {
        unr = array_index_nospec(unr, NR_syscalls);
        regs->ax = x64_sys_call(regs, unr);
        return true;
}
```

음수를 부호 없는 수로 바꾸면 아주 큰 수가 되므로 비교 한 번으로 양쪽 범위를 모두 막는다. `array_index_nospec()`은 CPU가 비교 결과를 기다리지 않고 미리 실행하더라도 범위를 벗어난 값이 쓰이지 않게 한다. Spectre 계열 공격의 대책이다.

## 본체를 정의하는 매크로

시스템 콜의 본체는 `SYSCALL_DEFINE숫자` 매크로로 정의한다. 숫자는 인자의 개수다. `hostname testns` 명령이 결국 도달하는 곳이 다음 코드다.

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

짧지만 시스템 콜이 갖춰야 할 순서가 모두 들어 있다.

1. **권한 검사**: 지금 프로세스가 이 자원을 바꿔도 되는가.
2. **값 검사**: 길이가 음수이거나 버퍼보다 크지 않은가.
3. **복사**: 사용자 메모리의 내용을 커널 메모리로 가져온다.
4. **잠금**: 다른 CPU가 동시에 바꾸지 못하게 한다.
5. **변경**: 실제 값을 바꾼다.
6. **결과 반환**: 성공이면 0, 실패면 음수 오류 번호다.

커널 취약점의 상당수는 이 중 하나가 빠지거나 순서가 잘못된 경우다. 길이 검사가 빠지면 버퍼를 넘어 쓰고, 잠금이 빠지면 경쟁 상태가 되며, 권한 검사가 빠지면 일반 사용자가 바꾸면 안 되는 것을 바꾼다.

## 사용자 포인터를 다루는 법

사용자가 넘긴 포인터에는 세 가지 위험이 있다.

**커널 주소일 수 있다.** 확인 없이 그 주소에 쓰면 사용자가 커널 메모리를 마음대로 바꾸게 된다. `access_ok()`가 사용자 공간의 범위인지 확인한다.

**연결되지 않은 주소일 수 있다.** 접근하면 페이지 폴트가 난다. `copy_from_user()`는 폴트가 나도 커널이 죽지 않고 복사하지 못한 바이트 수를 돌려주도록 만들어져 있다. 0이 아니면 `-EFAULT`를 돌려주는 것이 관례다.

**읽는 사이에 바뀔 수 있다.** 같은 프로세스의 다른 스레드가 메모리를 바꿀 수 있다. 커널이 길이를 한 번 읽어 검사하고, 사용할 때 다시 읽으면 검사한 값과 사용한 값이 다를 수 있다. 이것을 **이중 읽기**(double fetch)라 부르며 TOCTOU(time of check to time of use), 즉 검사 시점과 사용 시점의 차이로 생기는 결함의 한 종류다. 한 번만 복사하고 그 사본을 검사하고 사용하면 피할 수 있다.

```c
/* 잘못된 예: 길이를 두 번 읽는다 */
if (get_user(len, &uarg->len) || len > MAX)
        return -EINVAL;
if (copy_from_user(buf, uarg, sizeof(*uarg)))
        return -EFAULT;
memcpy(dst, src, buf->len);     /* 검사한 len과 다를 수 있다 */
```

## 돌아가는 길

`syscall_exit_to_user_mode()`는 그냥 돌아가지 않고 밀린 일을 확인한다. 다른 태스크에 CPU를 양보해야 하면 스케줄러를 부르고, 처리할 시그널이 있으면 처리한다. `Ctrl+C`를 눌렀을 때 프로세스가 실제로 종료되는 곳은 대개 이렇게 커널에서 사용자 모드로 돌아가는 경계다.

## vDSO: 커널에 들어가지 않는 시스템 콜

현재 시각을 묻는 `clock_gettime()`은 매우 자주 불린다. 커널은 시각 계산에 필요한 값과 작은 코드를 모든 프로세스의 주소 공간에 읽기 전용으로 붙여 둔다. 이것이 **vDSO**(virtual dynamic shared object)다. C 라이브러리는 이 코드를 일반 함수처럼 불러 모드 전환 없이 시각을 얻는다. 그래서 `strace`에 `clock_gettime`이 보이지 않을 때가 많다.

## 직접 해 보기

`hostname` 명령이 부르는 시스템 콜을 본다.

```bash
strace -e trace=sethostname unshare -Uru hostname testns
```

`strace`는 자식 프로세스까지 따라가려면 `-f`가 필요하지만, `unshare`는 같은 프로세스에서 `exec`로 `hostname`을 실행하므로 여기서는 없어도 된다.

어떤 시스템 콜이 얼마나 불리는지 통계를 낸다.

```bash
strace -c ls /usr/bin > /dev/null
```

## 확인 문제

1. `sethostname`에서 `len` 검사가 `copy_from_user()`보다 뒤에 있으면 어떤 결함이 되는가?
2. 커널이 사용자의 스택 포인터를 그대로 쓰면 왜 위험한가?
3. `copy_from_user()`로 구조체를 통째로 복사한 뒤 그 사본만 쓰면 이중 읽기가 생기지 않는 이유는?

## 풀이

1. 검사하기 전에 이미 버퍼를 넘어 복사하므로 막지 못한다.
2. 사용자 프로그램은 스택 포인터에 아무 값이나 넣을 수 있다. 커널이 그것을 그대로 쓰면 공격자가 정한 주소에 커널의 데이터를 쓰게 된다. 그래서 진입할 때 커널 스택으로 바꾼다.
3. 복사한 뒤 사용자가 원본을 바꾸어도 커널의 사본은 변하지 않는다. 검사한 값과 쓰는 값이 같다.

소스는 리눅스 6.18.23 기준이다. 긴 함수는 핵심만 남겼고, 주석 일부는 한국어로 바꿨다.
