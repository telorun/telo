//! The analysis of a manifest tree, assembled as `telo check` assembles it, held to what
//! the Node analyzer reports for the same tree: every diagnostic whole, `data` included, and
//! the range each is shown at. Each expectation was recorded by running the Node analyzer
//! over these files; `filePath` and the located file are relative to the entry's directory.

use std::collections::HashMap;

use serde_json::{json, Value};
use telo_analyzer::{
    analyze, analyze_loaded_graph, assemble_graph_diagnostics, DependencyAnalysisOptions, load_graph, locate_diagnostic, unapplied_library_migrations, LoadError,
    AnalysisDiagnostic, DiagnosticData, ManifestLoader, ManifestSource, ReadManifest,
};

/// Files by absolute path; a directory reads its `telo.yaml`.
struct MemorySource(HashMap<String, String>);

impl ManifestSource for MemorySource {
    fn supports(&self, _: &str) -> bool {
        true
    }

    fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
        let source = if self.0.contains_key(path) { path.to_string() } else { format!("{path}/telo.yaml") };
        let text = self.0.get(&source).cloned().ok_or_else(|| LoadError::Io {
            path: path.to_string(),
            message: "not found".to_string(),
        })?;
        Ok(ReadManifest { text, source })
    }
}

fn relative(value: &mut Value, dir: &str) {
    match value {
        Value::String(text) => {
            if let Some(rest) = text.strip_prefix(dir) {
                *text = rest.to_string();
            }
        }
        Value::Object(map) => map.values_mut().for_each(|v| relative(v, dir)),
        Value::Array(items) => items.iter_mut().for_each(|v| relative(v, dir)),
        _ => {}
    }
}

fn check(files: &[(&str, &str)], entry: &str) -> Value {
    let loader = ManifestLoader::new(vec![Box::new(MemorySource(
        files.iter().map(|(path, text)| (path.to_string(), text.to_string())).collect(),
    ))]);
    let graph = load_graph(&loader, entry).expect("graph loads");
    let analysis = analyze(&graph);
    let dir = format!("{}/", entry.rsplit_once('/').unwrap().0);
    let rows = assemble_graph_diagnostics(&graph, analysis)
        .diagnostics
        .iter()
        .map(|d| {
            let located = locate_diagnostic(&graph, d).expect("located");
            let mut row = serde_json::to_value(d).unwrap();
            row["located"] = json!({ "file": located.file, "range": located.range });
            relative(&mut row, &dir);
            row
        })
        .collect();
    Value::Array(rows)
}

#[test]
fn every_refusal_the_analysis_makes_in_node_s_order() {
    let files = [
        ("/ws/app/telo.yaml", "kind: Telo.Application\nmetadata: { name: Telo }\nimports:\n  Lib: ../lib\n  Two: ../two\ntargets:\n  - invoke: { kind: Self.Greeter, name: greeter }\n---\nkind: Telo.Definition\nmetadata: { name: Greeter }\nextends: Telo.Operation\ncontrollers: [pkg:npm/greeter@1.0.0]\n---\nkind: Telo.Definition\nmetadata: { name: Router }\nextends: Telo.Operation\ncontrollers: [pkg:npm/router@1.0.0]\nschema:\n  type: object\n  properties:\n    handler: { x-telo-ref: { kind: Telo.Operation, use: call } }\n---\nkind: Self.Greeter\nmetadata: { name: greeter }\n---\nkind: Self.Router\nmetadata: { name: router }\nhandler: { kind: Self.Greeter, name: greeter }\n"),
        ("/ws/lib/telo.yaml", "kind: Telo.Library\nmetadata: { name: CapLib }\n---\nkind: Telo.Definition\nmetadata: { name: M }\nextends: Telo.Template\n"),
        ("/ws/two/telo.yaml", "kind: Telo.Library\nmetadata: { name: CapTwo }\nimports: { Inner: ../lib }\n---\nkind: Telo.Abstract\nmetadata: { name: A }\n"),
    ];
    let expected: Value = serde_json::from_str(r#"[
 {
  "severity": 1,
  "code": "KIND_PREFIX_RESERVED",
  "source": "telo-analyzer",
  "message": "Telo.Application/Telo: A module may not be named 'Telo': `Telo.<Kind>` names a built-in kind and `Self.<Kind>` the declaring module's own, so its kinds would replace them. Rename the module.",
  "data": {
   "resource": {
    "kind": "Telo.Application",
    "name": "Telo"
   },
   "filePath": "telo.yaml",
   "path": "metadata.name"
  },
  "located": {
   "file": "telo.yaml",
   "range": {
    "start": {
     "line": 1,
     "character": 18
    },
    "end": {
     "line": 1,
     "character": 22
    }
   }
  }
 },
 {
  "severity": 1,
  "code": "EXTENDS_NOT_DECLARABLE",
  "source": "telo-analyzer",
  "message": "Imported library 'CapLib', reached through import 'Lib': Telo.Definition/M: 'extends: Telo.Template' names no role a kind declared in a module can be: The lifecycle of a document that declares rather than runs: an application, a library, an import, a kind or a need type. Read by the kernel while it loads a module, never instantiated, and reserved for the built-in vocabulary — a kind declared in a module never takes this role. Extend one of: Telo.Callable, Telo.Component, Telo.Mount, Telo.Operation, Telo.Provider, Telo.Service, Telo.Sink, Telo.Task, Telo.Type.",
  "data": {
   "filePath": "telo.yaml",
   "path": "imports.Lib",
   "writtenAt": {
    "resource": {
     "kind": "Telo.Definition",
     "name": "M"
    },
    "filePath": "/ws/lib/telo.yaml",
    "path": "extends"
   }
  },
  "located": {
   "file": "telo.yaml",
   "range": {
    "start": {
     "line": 3,
     "character": 7
    },
    "end": {
     "line": 3,
     "character": 13
    }
   }
  }
 },
 {
  "severity": 1,
  "code": "KIND_ROLE_MISSING",
  "source": "telo-analyzer",
  "message": "Imported library 'CapTwo', reached through import 'Two': Telo.Abstract/A: reaches no role — extend one, or make it a named shape",
  "data": {
   "filePath": "telo.yaml",
   "path": "imports.Two",
   "writtenAt": {
    "resource": {
     "kind": "Telo.Abstract",
     "name": "A"
    },
    "filePath": "/ws/two/telo.yaml",
    "path": ""
   }
  },
  "located": {
   "file": "telo.yaml",
   "range": {
    "start": {
     "line": 4,
     "character": 7
    },
    "end": {
     "line": 4,
     "character": 13
    }
   }
  }
 },
 {
  "severity": 1,
  "code": "INVALID_REFERENCE_FORM",
  "source": "telo-analyzer",
  "message": "Telo.Application/Telo: object reference '{ kind, name }' at 'targets[0].invoke' is not supported; write it as '!ref greeter'",
  "data": {
   "resource": {
    "kind": "Telo.Application",
    "name": "Telo"
   },
   "filePath": "telo.yaml",
   "path": "targets[0].invoke",
   "quotedPlace": [
    {
     "before": "Telo.Application/Telo: object reference '{ kind, name }' at '",
     "after": "' is not supported; write it as '!ref greeter'",
     "place": "targets[0].invoke",
     "from": 0,
     "path": "targets[0].invoke",
     "form": "dotted"
    }
   ]
  },
  "located": {
   "file": "telo.yaml",
   "range": {
    "start": {
     "line": 6,
     "character": 12
    },
    "end": {
     "line": 6,
     "character": 49
    }
   }
  }
 },
 {
  "severity": 1,
  "code": "INVALID_REFERENCE_FORM",
  "source": "telo-analyzer",
  "message": "Self.Router (Telo.Router)/router: object reference '{ kind, name }' at 'handler' is not supported; write it as '!ref greeter'",
  "data": {
   "resource": {
    "kind": "Self.Router",
    "name": "router"
   },
   "filePath": "telo.yaml",
   "path": "handler",
   "quotedPlace": [
    {
     "before": "Self.Router (Telo.Router)/router: object reference '{ kind, name }' at '",
     "after": "' is not supported; write it as '!ref greeter'",
     "place": "handler",
     "from": 0,
     "path": "handler",
     "form": "dotted"
    }
   ]
  },
  "located": {
   "file": "telo.yaml",
   "range": {
    "start": {
     "line": 27,
     "character": 9
    },
    "end": {
     "line": 27,
     "character": 46
    }
   }
  }
 }
]"#).unwrap();
    assert_eq!(check(&files, "/ws/app/telo.yaml"), expected);
}

/// A kind declaring `name` only through the kind it extends makes `{ kind, name }` an
/// inline declaration, so no reference form is refused.
#[test]
fn a_name_declared_through_extends_is_not_a_legacy_reference_form() {
    let files = [(
        "/ws/telo.yaml",
        "kind: Telo.Application\nmetadata: { name: ExtendsApp }\ntargets:\n  - { invoke: { kind: Self.Child, name: child } }\n---\nkind: Telo.Definition\nmetadata: { name: Base }\nextends: Telo.Operation\ncontrollers: [pkg:npm/base@1.0.0]\nschema:\n  type: object\n  properties:\n    name: { type: string }\n---\nkind: Telo.Definition\nmetadata: { name: Child }\nextends: Self.Base\n",
    )];
    assert_eq!(check(&files, "/ws/telo.yaml"), json!([]));
}

#[test]
fn an_unapplied_library_migration_names_its_library_by_name_when_two_modules_share_it() {
    let files = [
        ("/ws/app/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\nimports: { A: ../a, B: ../b }\n---\nkind: B.Thing\nmetadata: { name: thing }\nold: x\n"),
        ("/ws/a/telo.yaml", "kind: Telo.Library\nmetadata: { name: Shared, version: 1.0.0 }\n"),
        ("/ws/b/telo.yaml", "kind: Telo.Library\nmetadata: { name: Shared, version: 1.0.0 }\nexports: { kinds: [Thing] }\nmigrations:\n  LIB_OLD_RENAMED:\n    reason: Renamed.\n    rules:\n      - { rewrite: Self.Thing, match: { type: object, required: [old] }, move: { /old: /new } }\n---\nkind: Telo.Definition\nmetadata: { name: Thing }\nextends: Telo.Operation\nschema: { type: object, properties: { new: { type: string } } }\n"),
    ];
    let loader = ManifestLoader::new(vec![Box::new(MemorySource(
        files.iter().map(|(path, text)| (path.to_string(), text.to_string())).collect(),
    ))]);
    let graph = load_graph(&loader, "/ws/app/telo.yaml").expect("graph loads");
    let found = unapplied_library_migrations(&graph);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].library, "Shared");
    assert!(found[0].message(|file| file.to_string()).contains("imports.B: Shared (/ws/b"));
}

#[test]
fn a_shape_chain_through_a_module_sharing_a_name_closes_no_cycle() {
    let files = [
        ("/ws/app/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\nimports: { A: ../a, B: ../b }\n"),
        ("/ws/a/telo.yaml", "kind: Telo.Library\nmetadata: { name: Shared, version: 1.0.0 }\nexports: { resources: [X] }\n---\nkind: Telo.JsonSchema\nmetadata: { name: X }\nschema: { type: string }\n"),
        ("/ws/b/telo.yaml", "kind: Telo.Library\nmetadata: { name: Shared, version: 1.0.0 }\nimports: { Other: ../a }\nexports: { resources: [X, Y] }\n---\nkind: Telo.JsonSchema\nmetadata: { name: X }\nschema:\n  allOf:\n    - { $ref: \"telo://Self/Y\" }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Y }\nschema:\n  allOf:\n    - { $ref: \"telo://Other/X\" }\n"),
    ];
    let loader = ManifestLoader::new(vec![Box::new(MemorySource(
        files.iter().map(|(path, text)| (path.to_string(), text.to_string())).collect(),
    ))]);
    let graph = load_graph(&loader, "/ws/app/telo.yaml").expect("graph loads");
    let found = analyze_loaded_graph(&graph, &DependencyAnalysisOptions { store: None, memo: None }).diagnostics;
    assert_eq!(found, vec![], "a library's own verdict, not only the entry's");
}

/// A schema `levels` mappings deep.
fn nest(levels: usize) -> String {
    (1..levels).fold("{ type: string }".to_string(), |value, _| format!("{{ if: true, then: {value} }}"))
}

/// Every module reaching one that did not load as written — here through an import and, below it, a
/// scoped import — has its findings held back, in every file; a module reaching none keeps its own.
#[test]
fn what_reaches_a_module_that_did_not_load_as_written_is_held_back_at_any_distance() {
    let library = |name: &str, rest: &str| format!("kind: Telo.Library\nmetadata: {{ name: {name}, version: 1.0.0 }}\n{rest}");
    let mid = "---\nkind: Telo.Sequence\nmetadata: { name: run }\nwith:\n  - { kind: Telo.Import, metadata: { name: Inner }, source: ../broken }\nsteps: []\n";
    let files: Vec<(&str, String)> = vec![
        ("/ws/telo.yaml", "kind: Telo.Application\nmetadata: { name: App, version: 1.0.0 }\nimports: { Mid: ./mid, Fine: ./fine }\ninclude: [./part.yaml]\n".to_string()),
        ("/ws/part.yaml", String::new()),
        ("/ws/mid/telo.yaml", library("Mid", mid)),
        ("/ws/broken/telo.yaml", library("Broken", "include: [./part.yaml]\n")),
        ("/ws/broken/part.yaml", "a: 1\na: 2\n".to_string()),
        ("/ws/fine/telo.yaml", library("Fine", "")),
    ];
    let loader = ManifestLoader::new(vec![Box::new(MemorySource(files.iter().map(|(path, text)| (path.to_string(), text.clone())).collect()))]);
    let graph = load_graph(&loader, "/ws/telo.yaml").expect("graph loads");
    let found = files
        .iter()
        .map(|(file, _)| AnalysisDiagnostic::error("FOUND", *file, DiagnosticData { file_path: Some(file.to_string()), ..Default::default() }))
        .collect();
    let mut held: Vec<String> = assemble_graph_diagnostics(&graph, found).suppressed.into_iter().map(|d| d.message).collect();
    held.sort();
    assert_eq!(held, ["/ws/broken/part.yaml", "/ws/broken/telo.yaml", "/ws/mid/telo.yaml", "/ws/part.yaml", "/ws/telo.yaml"]);
}

#[test]
fn a_named_shape_declared_in_a_scope_and_nested_too_deep_is_the_one_finding_of_its_module() {
    let text = format!(
        "kind: Telo.Application\nmetadata: {{ name: Acme, version: 1.0.0 }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Shape }}\nextends: Telo.Type\nschema: {{ type: object, properties: {{ schema: {{ type: object }} }} }}\n---\nkind: Telo.Sequence\nmetadata: {{ name: run }}\nwith:\n  - kind: Self.Shape\n    metadata: {{ name: Tree }}\n    schema: {}\n  - kind: Telo.Value\n    metadata: {{ name: answer }}\n    inputType: {{ kind: Telo.JsonSchema, schema: {{ $ref: \"telo://Self/Tree\" }} }}\n    value: 1\nsteps:\n  - {{ name: a, invoke: !ref answer, inputs: {{ x: 1 }} }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Box }}\nextends: Nowhere.Box\nschema: {{ type: object }}\n",
        nest(100)
    );
    let found = check(&[("/ws/telo.yaml", &text)], "/ws/telo.yaml");
    let codes: Vec<(&str, &str)> = found
        .as_array()
        .expect("a list")
        .iter()
        .map(|d| (d["code"].as_str().unwrap(), d["message"].as_str().unwrap().split(" cannot").next().unwrap()))
        .collect();
    assert_eq!(codes, [("SCHEMA_NESTING_EXCEEDED", "Self.Shape (Acme.Shape)/Tree: the resource")]);
}

/// A module writing a choice has no analyzed set here (3e-19), so the shape's own report is owed; what
/// it holds back in Node is held back all the same.
#[test]
fn a_named_shape_nested_too_deep_beside_a_choice_holds_back_the_other_findings_of_its_module() {
    let app = |body: &str| {
        let text = format!(
            "kind: Telo.Application\nmetadata: {{ name: Acme, version: 1.0.0 }}\nvariables: {{ flag: {{ type: boolean, env: FLAG, default: false }} }}\n---\n{body}---\nkind: Telo.Definition\nmetadata: {{ name: Box }}\nextends: Nowhere.Box\nschema: {{ type: object }}\n---\nkind: Telo.Value\nmetadata: {{ name: chosen }}\nvalue: !if {{ if: !cel variables.flag, then: 1, else: 2 }}\n"
        );
        let found = check(&[("/ws/telo.yaml", &text)], "/ws/telo.yaml");
        found.as_array().expect("a list").iter().map(|d| d["code"].as_str().unwrap().to_string()).collect::<Vec<_>>()
    };
    let scope = |member: &str| format!("kind: Telo.Sequence\nmetadata: {{ name: run }}\nwith:\n  - {member}\nsteps: []\n");
    let shape = |schema: &str| format!("{{ kind: Telo.JsonSchema, metadata: {{ name: Tree }}, schema: {schema} }}");
    let deep = nest(100);
    let held: [(&str, String); 4] = [
        ("a scope member", scope(&shape(&deep))),
        ("an option of a scope member's schema", scope(&shape(&format!("!if {{ if: !cel variables.flag, then: {deep}, else: {{ type: string }} }}")))),
        ("an option of a scope", scope(&format!("!if {{ if: !cel variables.flag, then: {} }}", shape(&deep)))),
        ("an inline declaration", format!("kind: Telo.Value\nmetadata: {{ name: answer }}\ninputType: {}\nvalue: 1\n", shape(&deep))),
    ];
    for (case, body) in held {
        assert_eq!(app(&body), [] as [&str; 0], "{case}");
    }
    let body_entry = format!(
        "kind: Telo.Definition\nmetadata: {{ name: Tpl }}\nextends: Telo.Operation\nschema: {{ type: object }}\nresources:\n  - {}\n  - {{ kind: Telo.Value, metadata: {{ name: v }}, value: 1 }}\ninvoke: !ref v\n",
        shape(&deep)
    );
    for (case, body) in [("a shape within the limit", scope(&shape(&nest(99)))), ("a template body's entry", body_entry)] {
        assert_eq!(app(&body), ["EXTENDS_MALFORMED"], "{case}");
    }
}
