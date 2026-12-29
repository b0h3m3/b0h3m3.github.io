---
title: "리눅스 커널 3장: 부팅"
description: "전원을 켠 뒤 로그인 화면이 나올 때까지 제어권은 펌웨어, 부트로더, 커널, 첫 번째 사용자 프로세스 순서로 넘어간다."
date: 2026-12-29 09:03:00 +0900
cat: security
permalink: /security/3/
---

전원을 켠 뒤 로그인 화면이 나올 때까지 제어권은 펌웨어, 부트로더, 커널, 첫 번째 사용자 프로세스 순서로 넘어간다. 커널은 이 과정에서 메모리와 스케줄러를 준비하고, PID 1을 실행한 뒤로는 요청을 기다리는 쪽이 된다.

## 펌웨어와 부트로더

CPU는 전원이 들어오면 정해진 주소의 펌웨어를 실행한다. 요즘 PC는 UEFI, 오래된 PC는 BIOS다. 펌웨어는 메모리와 기본 장치를 초기화하고 디스크에서 부트로더를 찾아 실행한다. Ubuntu에서는 보통 GRUB이 그 역할을 한다.

GRUB은 디스크에서 두 파일을 메모리에 올린다.

- **커널 이미지**: `/boot/vmlinuz-버전`. 압축된 커널이다.
- **initramfs**: `/boot/initrd.img-버전`. 초기에 쓸 작은 루트 파일 시스템이다.

그리고 **커널 명령줄**을 넘겨준다. 명령줄은 부팅할 때 커널에 주는 설정으로, 실행 중인 시스템에서는 `/proc/cmdline`에서 볼 수 있다. `root=UUID=...`는 진짜 루트 파일 시스템의 위치이고, `quiet`은 메시지를 줄이라는 뜻이다.

**보안 부팅**(Secure Boot)을 켜면 이 단계마다 다음 단계의 서명을 확인한다. 펌웨어가 부트로더를, 부트로더가 커널을, 커널이 모듈을 확인하는 식으로 이어진다. 중간에 확인하지 않는 고리가 하나라도 있으면 그 뒤의 신뢰가 무너진다.

## 압축 해제와 KASLR

커널 이미지의 앞부분에는 자기 자신의 압축을 푸는 작은 코드가 있다. 이 코드는 커널을 풀어놓을 위치를 무작위로 고른다. 이것이 **KASLR**(kernel address space layout randomization)이다. 커널 함수의 주소가 부팅할 때마다 바뀌므로, 공격자가 주소를 미리 알고 코드를 짜기 어려워진다.

## start\_kernel

CPU 구조별 초기화가 끝나면 `init/main.c`의 `start_kernel()`로 들어온다. 커널에서 CPU 종류와 상관없는 C 코드가 본격적으로 시작되는 곳이다. 이 함수는 초기화 함수 약 100개를 차례로 부른다. 순서에는 이유가 있다. 앞의 것이 준비돼야 뒤의 것이 돌 수 있다.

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

메모리 할당기가 있어야 스케줄러가 자료구조를 만들 수 있고, 예외 처리기가 있어야 그 뒤의 오류를 잡을 수 있다. 인터럽트는 받아서 처리할 준비가 끝난 뒤에야 켠다. `cred_init()`과 `security_init()`이 첫 사용자 프로세스보다 훨씬 앞에 있다는 점도 눈여겨볼 만하다. 권한 체계는 사용자 코드가 돌기 전에 갖춰져야 한다.

호스트가 쓰는 최초의 namespace들은 이 과정에서 준비된다. 최초의 user namespace는 `init_user_ns`, 최초의 network namespace는 `init_net`이라는 전역 변수로 커널에 들어 있다. 권한 검사 함수 `capable()`이 "최초의 user namespace"를 기준으로 검사할 수 있는 이유다.

## 0번, 1번, 2번 프로세스

`start_kernel()`을 실행하던 흐름 자체가 PID 0인 **idle 태스크**가 된다. 마지막에 부르는 `rest_init()`이 나머지 둘을 만든다.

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

## 드라이버 초기화: initcall

PID 1이 될 `kernel_init`은 처음에는 커널 스레드로 돈다. 사용자 프로그램으로 넘어가기 전에 드라이버와 서브시스템의 초기화 함수를 부른다. 이 함수들은 각 소스 파일에서 `module_init()`이나 `subsys_initcall()` 같은 매크로로 등록해 둔 것이다. 순서는 등급으로 정한다.

```c
static const char *initcall_level_names[] __initdata = {
        "pure", "core", "postcore", "arch",
        "subsys", "fs", "device", "late",
};
```

버스를 관리하는 코드가 `subsys`에서 먼저 초기화되고, 그 버스에 꽂힌 장치의 드라이버가 `device`에서 초기화되는 식이다.

## 첫 사용자 프로세스

초기화가 끝나면 `kernel_init`은 부팅 때만 쓰는 메모리를 돌려주고, 코드 영역을 읽기 전용으로 바꾼 다음, 사용자 프로그램을 실행한다.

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

이보다 앞서 initramfs의 `/init`이나 명령줄의 `init=`으로 지정한 프로그램이 있으면 그것을 먼저 시도한다. `init=/bin/sh`를 주면 셸이 PID 1로 뜬다. 부트로더 화면에 접근할 수 있는 사람이 비밀번호 없이 관리자 셸을 얻는 고전적인 방법이기도 하다. 그래서 물리적으로 접근 가능한 컴퓨터는 디스크 암호화와 부트로더 보호가 필요하다.

## initramfs가 필요한 이유

루트 파일 시스템이 암호화된 디스크나 RAID 위에 있으면, 그것을 여는 데 필요한 드라이버와 프로그램도 어딘가에 있어야 한다. 그런데 그 어딘가가 바로 아직 열지 못한 루트 파일 시스템이다. initramfs는 이 순환을 끊기 위해 메모리에 먼저 올리는 작은 파일 시스템이다. 필요한 모듈을 넣고 진짜 루트를 마운트한 다음 그쪽의 init으로 넘긴다.

시험용 커널을 QEMU로 띄울 때는 거꾸로 이 성질을 이용한다. 시험 프로그램 하나만 넣은 initramfs를 만들면 디스크 이미지 없이도 부팅해서 실험할 수 있다.

## 직접 해 보기

부팅 메시지에서 이 장의 단계를 찾아본다.

```bash
sudo dmesg | head -40
```

```bash
cat /proc/cmdline
```

PID 1과 2를 확인한다.

```bash
ps -p 1,2 -o pid,ppid,comm
```

둘의 부모 PID가 0으로 나온다. `rest_init()`에서 0번이 둘을 만들었기 때문이다.

## 확인 문제

1. `local_irq_enable()`이 `timers_init()`과 `softirq_init()`보다 뒤에 있는 이유는?
2. 코드에 `__init`이 붙은 함수를 부팅이 끝난 뒤 호출하면 어떤 일이 생길 수 있는가?
3. initramfs 없이 부팅할 수 있는 조건은 무엇인가?

## 풀이

1. 인터럽트를 켜는 순간 타이머 인터럽트가 들어올 수 있다. 처리할 구조가 준비되어 있지 않으면 초기화하지 않은 데이터에 접근한다.
2. 그 메모리는 부팅 뒤 해제되어 다른 용도로 쓰일 수 있다. 잘못된 코드를 실행하거나 접근 오류로 멈춘다.
3. 루트 파일 시스템이 있는 장치의 드라이버와 파일 시스템이 커널에 내장되어 있고, LVM이나 암호화처럼 사용자 공간의 준비가 필요 없어야 한다.

소스는 리눅스 6.18.23 기준이다. 긴 함수는 핵심만 남겼고, 주석 일부는 한국어로 바꿨다.
