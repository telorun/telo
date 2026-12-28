//! Every imported library's own declarations, by module and name — what a consumer's flattened set
//! does not carry, since it forwards only a library's export surface. A PARTIAL twin of
//! `../../nodejs/src/library-declarations.ts`: `declaration` alone; which modules are held, their
//! inputs and their imports have no reader here. A library is read on the first question about it.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use serde_json::Value;

use crate::inline_imports::IMPORT;
use crate::kind_declaration::is_kind_document;
use crate::loaded_types::LoadedGraph;
use crate::module_documents::{loaded_libraries, module_manifest_values, LoadedLibrary};
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of};

/// One library's declarations by name.
type Declarations = Rc<HashMap<String, Rc<Value>>>;

pub struct LibraryDeclarations<'g> {
    libraries: Vec<LoadedLibrary<'g>>,
    read: RefCell<HashMap<String, Declarations>>,
}

impl<'g> LibraryDeclarations<'g> {
    pub fn of(graph: &'g LoadedGraph) -> Self {
        LibraryDeclarations { libraries: loaded_libraries(graph), read: RefCell::default() }
    }

    /// The resource the library `module` declares under `name`.
    pub fn declaration(&self, module: &str, name: &str) -> Option<Rc<Value>> {
        let known = self.read.borrow().get(module).cloned();
        let declarations = known.unwrap_or_else(|| {
            let read: Declarations = Rc::new(self.declarations_of(module));
            self.read.borrow_mut().insert(module.to_string(), read.clone());
            read
        });
        declarations.get(name).cloned()
    }

    fn declarations_of(&self, module: &str) -> HashMap<String, Rc<Value>> {
        let libraries = self.libraries.iter().filter(|library| library.identity == module);
        let manifests = libraries.flat_map(|library| module_manifest_values(library.module, Some(library.identity)));
        manifests
            .filter(|m| !kind_of(m).is_some_and(|kind| kind == IMPORT || is_module_document(kind)) && !is_kind_document(m))
            .filter_map(|m| Some((name_of(&m)?.to_string(), Rc::new(m))))
            .collect()
    }
}
