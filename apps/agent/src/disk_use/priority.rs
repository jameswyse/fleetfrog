#[cfg(target_os = "linux")]
pub fn run_in_background() {
    const IOPRIO_WHO_PROCESS: libc::c_int = 1;
    const IOPRIO_IDLE: libc::c_int = 3 << 13;

    // SAFETY: Both calls change only the calling thread, and `priority` outlives the call.
    unsafe {
        let mut priority: libc::sched_param = std::mem::zeroed();

        priority.sched_priority = 0;
        libc::syscall(
            libc::SYS_sched_setscheduler,
            0,
            libc::SCHED_IDLE,
            &raw const priority,
        );
        libc::syscall(libc::SYS_ioprio_set, IOPRIO_WHO_PROCESS, 0, IOPRIO_IDLE);
    }
}

#[cfg(target_os = "macos")]
pub fn run_in_background() {
    // SAFETY: The call changes only the calling thread.
    unsafe {
        libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_BACKGROUND, 0);
    }
}
