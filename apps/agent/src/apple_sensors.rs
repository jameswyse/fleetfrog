use std::ffi::{c_char, c_void};

type IoObject = libc::mach_port_t;

#[link(name = "IOKit", kind = "framework")]
unsafe extern "C" {
    fn IOServiceMatching(name: *const c_char) -> *mut c_void;
    fn IOServiceGetMatchingService(main_port: libc::mach_port_t, matching: *mut c_void)
    -> IoObject;
    fn IOServiceOpen(
        service: IoObject,
        owner: libc::mach_port_t,
        kind: u32,
        connection: *mut IoObject,
    ) -> libc::kern_return_t;
    fn IOObjectRelease(object: IoObject) -> libc::kern_return_t;
    fn IOConnectCallStructMethod(
        connection: IoObject,
        selector: u32,
        input: *const c_void,
        input_size: usize,
        output: *mut c_void,
        output_size: *mut usize,
    ) -> libc::kern_return_t;
}

const HANDLE_REQUEST: u32 = 2;
const READ_VALUE: u8 = 5;

const CPU_AVERAGE: u32 = u32::from_be_bytes(*b"TCMb");

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct ValueKind {
    size: u32,
    kind: u32,
    attributes: u8,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Message {
    key: u32,
    version: [u16; 3],
    power_limits: [u32; 4],
    value_kind: ValueKind,
    result: u8,
    status: u8,
    request: u8,
    index: u32,
    value: [u8; 32],
}

const _: () = assert!(size_of::<Message>() == 80);

pub struct AppleSensors(IoObject);

impl AppleSensors {
    pub fn open() -> Option<Self> {
        #[expect(
            deprecated,
            reason = "libc points to the mach2 crate, which would be a new dependency for one function"
        )]
        // SAFETY: the name is NUL-terminated, IOKit consumes the dictionary and fills the connection.
        unsafe {
            let service = IOServiceGetMatchingService(0, IOServiceMatching(c"AppleSMC".as_ptr()));

            if service == 0 {
                return None;
            }

            let mut connection = 0;
            let result = IOServiceOpen(service, libc::mach_task_self(), 0, &mut connection);

            IOObjectRelease(service);
            (result == libc::KERN_SUCCESS).then_some(Self(connection))
        }
    }

    fn ask(&self, message: Message) -> Option<Message> {
        let mut answer = Message::default();
        let mut size = size_of::<Message>();

        // SAFETY: both structs have the size and layout that the controller's driver expects.
        let result = unsafe {
            IOConnectCallStructMethod(
                self.0,
                HANDLE_REQUEST,
                (&raw const message).cast(),
                size_of::<Message>(),
                (&raw mut answer).cast(),
                &mut size,
            )
        };

        (result == libc::KERN_SUCCESS && answer.result == 0).then_some(answer)
    }

    fn read(&self, key: u32) -> Option<[u8; 4]> {
        let answer = self.ask(Message {
            key,
            request: READ_VALUE,
            value_kind: ValueKind {
                size: 4,
                ..ValueKind::default()
            },
            ..Message::default()
        })?;

        answer.value.first_chunk().copied()
    }

    pub fn cpu_celsius(&self) -> Option<f64> {
        let celsius = f32::from_le_bytes(self.read(CPU_AVERAGE)?);

        (celsius.is_finite() && celsius > 0.0).then_some(celsius.into())
    }
}
