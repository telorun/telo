use std::collections::BTreeMap;
use std::io;

use telorun_application_archive::{ArchiveSink, TransferError};

#[derive(Default)]
pub struct MemorySink {
    pub files: BTreeMap<String, (bool, Vec<u8>)>,
    pub links: BTreeMap<String, String>,
    pub committed: bool,
    pub aborted: Option<String>,
    open: Option<(String, bool, Vec<u8>)>,
}

impl ArchiveSink for MemorySink {
    fn open_file(&mut self, path: &str, executable: bool, _: u64) -> io::Result<()> {
        assert!(self.open.is_none());
        self.open = Some((path.to_owned(), executable, Vec::new()));
        Ok(())
    }
    fn write(&mut self, chunk: &[u8]) -> io::Result<()> {
        self.open.as_mut().unwrap().2.extend_from_slice(chunk);
        Ok(())
    }
    fn close_file(&mut self) -> io::Result<()> {
        let (path, executable, bytes) = self.open.take().unwrap();
        self.files.insert(path, (executable, bytes));
        Ok(())
    }
    fn create_link(&mut self, path: &str, target: &str) -> io::Result<()> {
        self.links.insert(path.to_owned(), target.to_owned());
        Ok(())
    }
    fn commit(&mut self) -> io::Result<()> {
        assert!(self.open.is_none());
        self.committed = true;
        Ok(())
    }
    fn abort(&mut self, error: &TransferError) -> io::Result<()> {
        self.aborted = Some(error.to_string());
        Ok(())
    }
}
