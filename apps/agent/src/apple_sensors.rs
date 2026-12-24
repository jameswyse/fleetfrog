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
const KEY_AT_INDEX: u8 = 8;
const DESCRIBE_KEY: u8 = 9;

const KEY_COUNT: u32 = u32::from_be_bytes(*b"#KEY");
const FLOAT: u32 = u32::from_be_bytes(*b"flt ");
const FIRST_PERFORMANCE_CORE: u32 = u32::from_be_bytes(*b"Tp\0\0");
const AFTER_PERFORMANCE_CORES: u32 = u32::from_be_bytes(*b"Tq\0\0");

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

struct Controller(IoObject);

impl Controller {
    fn open() -> Option<Self> {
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

    fn key_at(&self, index: u32) -> Option<u32> {
        self.ask(Message {
            index,
            request: KEY_AT_INDEX,
            ..Message::default()
        })
        .map(|answer| answer.key)
    }

    fn is_float(&self, key: u32) -> bool {
        self.ask(Message {
            key,
            request: DESCRIBE_KEY,
            ..Message::default()
        })
        .is_some_and(|answer| answer.value_kind.kind == FLOAT)
    }

    fn first_index_from(&self, key: u32, count: u32) -> Option<u32> {
        let mut range = 0..count;

        while !range.is_empty() {
            let middle = range.start + (range.end - range.start) / 2;

            if self.key_at(middle)? < key {
                range.start = middle + 1;
            } else {
                range.end = middle;
            }
        }

        Some(range.start)
    }
}

pub struct AppleSensors {
    controller: Controller,
    keys: Vec<u32>,
}

impl AppleSensors {
    pub fn of_performance_cores() -> Option<Self> {
        let controller = Controller::open()?;
        let count = u32::from_be_bytes(controller.read(KEY_COUNT)?);
        let keys = (controller.first_index_from(FIRST_PERFORMANCE_CORE, count)?..count)
            .map_while(|index| {
                controller
                    .key_at(index)
                    .filter(|key| *key < AFTER_PERFORMANCE_CORES)
            })
            .filter(|key| controller.is_float(*key))
            .collect();

        Some(Self { controller, keys })
    }

    pub fn average_celsius(&self) -> Option<f64> {
        let readings: Vec<f64> = self
            .keys
            .iter()
            .filter_map(|key| self.controller.read(*key))
            .map(|value| f32::from_le_bytes(value).into())
            .filter(|celsius: &f64| celsius.is_finite() && *celsius > 0.0)
            .collect();

        (!readings.is_empty()).then(|| readings.iter().sum::<f64>() / readings.len() as f64)
    }
}
