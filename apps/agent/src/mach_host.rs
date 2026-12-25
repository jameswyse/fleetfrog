use std::sync::LazyLock;

#[expect(
    deprecated,
    reason = "libc points to the mach2 crate, which would be a new dependency for one function"
)]
static HOST: LazyLock<libc::mach_port_t> = LazyLock::new(|| unsafe { libc::mach_host_self() });

pub fn mach_host() -> libc::mach_port_t {
    *HOST
}
