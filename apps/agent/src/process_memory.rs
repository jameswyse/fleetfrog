pub fn footprint(process: u32) -> Option<u64> {
    let process = i32::try_from(process).ok()?;

    unsafe {
        let mut usage: libc::rusage_info_v4 = std::mem::zeroed();
        let result = libc::proc_pid_rusage(process, libc::RUSAGE_INFO_V4, (&raw mut usage).cast());

        (result == 0).then_some(usage.ri_phys_footprint)
    }
}
