//! Applying SPARQL Update. A request applies completely or not at all: every
//! change is logged and undone if a later operation fails.

use super::eval::{Active, Ctx};
use super::*;
use crate::dict::{BNODE, DEFAULT_GRAPH_ID, Dict, IRI};
use crate::store::{Quad, Store};

struct Log<'a> {
    store: &'a mut Store,
    changes: Vec<Change>,
}

#[derive(Clone, Copy)]
enum Change {
    Added(Quad),
    Removed(Quad),
    /// `Store::make(graph, on)` changed something.
    Made(u32, bool),
}

impl Log<'_> {
    fn add(&mut self, q: Quad) {
        if self.store.add(q) {
            self.changes.push(Change::Added(q));
        }
    }

    fn remove(&mut self, q: Quad) {
        if self.store.remove(q) {
            self.changes.push(Change::Removed(q));
        }
    }

    fn undo(&mut self) {
        while let Some(c) = self.changes.pop() {
            match c {
                Change::Added(q) => self.store.remove(q),
                Change::Removed(q) => self.store.add(q),
                Change::Made(g, on) => self.store.make(g, !on),
            };
        }
    }

    /// Make a named graph exist without quads, or (`on` false) only with them.
    fn make(&mut self, g: u32, on: bool) {
        if g != DEFAULT_GRAPH_ID && self.store.make(g, on) {
            self.changes.push(Change::Made(g, on));
        }
    }

    /// Remove a graph's quads; the graph stays, empty, unless `drop`.
    fn clear(&mut self, g: u32, drop: bool) {
        for q in self.quads_of(g) {
            self.remove(q);
        }
        self.make(g, !drop);
    }

    fn exists(&self, g: u32) -> bool {
        g == DEFAULT_GRAPH_ID || self.store.exists(g)
    }

    fn quads_of(&self, g: u32) -> Vec<Quad> {
        let mut out = Vec::new();
        self.store.scan([0, 0, 0, g], &mut out);
        out.chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect()
    }
}

pub fn execute(u: &Update, dict: &mut Dict, store: &mut Store) -> Result<(), &'static str> {
    let mut log = Log { store, changes: Vec::new() };
    for op in &u.ops {
        if let Err(e) = apply(op, dict, &mut log, &u.base) {
            log.undo();
            return Err(e);
        }
        // A SERVICE in a WHERE that failed (not SILENT) fails the update.
        if crate::fetch::f().error.is_some() {
            log.undo();
            return Err("SERVICE failed");
        }
    }
    // Waiting for the host: undone; it runs the update again with the answers.
    if crate::fetch::f().waiting {
        log.undo();
    }
    Ok(())
}

/// A quad from a template under a solution; None if a position is unbound or invalid.
fn quad(t: &QuadTemplate, row: &[u32], bnodes: &[u32], default: u32, dict: &mut Dict) -> Option<Quad> {
    let s = inst(&t[0], row, bnodes, dict)?;
    let p = inst(&t[1], row, bnodes, dict)?;
    let o = inst(&t[2], row, bnodes, dict)?;
    let g = match &t[3] {
        Tt::Term(0) => default,
        g => inst(g, row, bnodes, dict)?,
    };
    let kind = |id: u32| dict.term(id).map_or(0, |t| t.kind);
    if !matches!(kind(s), IRI | BNODE) || kind(p) != IRI || !(g == DEFAULT_GRAPH_ID || kind(g) == IRI) {
        return None;
    }
    Some([s, p, o, g])
}

fn apply(op: &UpdateOp, dict: &mut Dict, log: &mut Log, base: &[u8]) -> Result<(), &'static str> {
    match op {
        UpdateOp::Data { insert, quads, bnodes } => {
            let fresh: Vec<u32> = (0..*bnodes).map(|_| dict.fresh_bnode()).collect();
            for t in quads {
                if let Some(q) = quad(t, &[], &fresh, DEFAULT_GRAPH_ID, dict) {
                    if *insert { log.add(q) } else { log.remove(q) }
                }
            }
        }
        UpdateOp::Modify { delete, insert, bnodes, with, using, select, nvars } => {
            let (default, named) = match (using, with) {
                (Some((d, n)), _) => (d.clone(), Some(n.clone())),
                (None, Some(w)) => (alloc::vec![*w], None),
                (None, None) => (alloc::vec![DEFAULT_GRAPH_ID], None),
            };
            let rows = {
                let mut ctx = Ctx::new(dict, log.store, default, named, base, *nvars);
                ctx.select(select, &alloc::vec![0u32; *nvars], Active::Default)
            };
            let target = with.unwrap_or(DEFAULT_GRAPH_ID);
            let mut removes = Vec::new();
            let mut adds = Vec::new();
            for r in &rows {
                for t in delete {
                    if let Some(q) = quad(t, r, &[], target, dict) {
                        removes.push(q);
                    }
                }
                let fresh: Vec<u32> = (0..*bnodes).map(|_| dict.fresh_bnode()).collect();
                for t in insert {
                    if let Some(q) = quad(t, r, &fresh, target, dict) {
                        adds.push(q);
                    }
                }
            }
            removes.into_iter().for_each(|q| log.remove(q));
            adds.into_iter().for_each(|q| log.add(q));
        }
        UpdateOp::Load { silent, iri, graph } => {
            // Not answered yet: the update waits (abi.rs undoes it and returns -3).
            if let Some(i) = crate::fetch::load(*iri) {
                let r = &crate::fetch::f().reqs[i];
                if r.state == crate::fetch::ANSWERED {
                    for t in r.answer.chunks_exact(3) {
                        log.add([t[0], t[1], t[2], *graph]);
                    }
                } else if !silent {
                    let mut why = b"LOAD <".to_vec();
                    why.extend_from_slice(dict.value(*iri));
                    why.extend_from_slice(b">: ");
                    why.extend_from_slice(&r.why);
                    crate::fetch::fail(why);
                    return Err("LOAD failed");
                }
            }
        }
        UpdateOp::Clear { drop, silent, target } => {
            let graphs: Vec<u32> = match target {
                Target::Graph(g) if !log.exists(*g) => return if *silent { Ok(()) } else { Err("no such graph") },
                Target::Graph(g) => alloc::vec![*g],
                Target::Default => alloc::vec![DEFAULT_GRAPH_ID],
                Target::Named => log.store.graphs().into_iter().filter(|&g| g != DEFAULT_GRAPH_ID).collect(),
                Target::All => log.store.graphs(),
            };
            for g in graphs {
                log.clear(g, *drop);
            }
        }
        UpdateOp::Create { silent, graph } => {
            if !log.exists(*graph) {
                log.make(*graph, true);
            } else if !silent {
                return Err("graph already exists");
            }
        }
        UpdateOp::Transfer { op, silent, from, to } => {
            let (from, to) = (if *from == 0 { DEFAULT_GRAPH_ID } else { *from }, if *to == 0 { DEFAULT_GRAPH_ID } else { *to });
            if from == to {
                return Ok(());
            }
            if !log.exists(from) {
                return if *silent { Ok(()) } else { Err("no such graph") };
            }
            let source = log.quads_of(from);
            // The target exists from here on, even when nothing is copied into it.
            if *op != Transfer::Add {
                log.clear(to, false);
            } else if !log.exists(to) {
                log.make(to, true);
            }
            for q in &source {
                log.add([q[0], q[1], q[2], to]);
            }
            if *op == Transfer::Move {
                log.clear(from, true);
            }
        }
    }
    Ok(())
}
