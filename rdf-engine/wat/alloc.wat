;; Memory, allocator, the input and result buffers, errors, byte helpers.
;;
;; Layout: [0, 272) free-list heads, one i32 per size class (classes 6..64; at
;; 128, class 32's, the large blocks' list, $big);
;; then static strings (build.ts); the heap starts at $HEAP and grows by
;; bumping $top. Blocks have no header: callers pass the size back to $free,
;; as they always know it (a string's length, a list's capacity, ...).
;;
;; Size classes are 2^k and 3*2^(k-1) bytes (8, 12, 16, 24, 32, 48, ...), so
;; a block wastes at most a third. A freed small block (under 64 KiB) goes on
;; its class's list and is reused by the next allocation of that class: O(1)
;; both ways.
;;
;; Large blocks (64 KiB and more: a query's tables, the store's) are few, and
;; they grow: a table doubling through its classes leaves each smaller block
;; behind. Kept on class lists, those blocks served only requests of their own
;; size, so a heavy query grew the memory by several times what it held at
;; once (#548). A freed large block goes instead on one list in address order
;; ($big), merged with the free blocks either side, and given back to the top
;; when it ends there; a large request takes the first block that fits, a part
;; of it if larger.

(import "env" "now" (func $clock_import (result f64)))
(import "env" "random" (func $random (result f64)))
;; SPARQL extensions (EXTENSIONS.md): the host's Math and Intl
(import "env" "math" (func $math (param i32 f64 f64) (result f64)))
(import "env" "intl" (func $intl (param i32 i32 i32 i32 i32) (result i32)))

(memory (export "memory") 2)

(global $top (mut i32) (i32.const 0))

;; A query clock fault must return through normal native cleanup. The official
;; host retains its cause and raises it after the export returns. Unbudgeted
;; callback failures are not caught by that host and gain no recovery promise.
(func $now_ms (result f64)
  (local $value f64)
  (local.set $value (call $clock_import))
  (if (i32.and (global.get $bu_active)
        (i32.or (f64.ne (local.get $value) (local.get $value))
                (f64.eq (f64.abs (local.get $value)) (f64.const inf)))) (then
    (global.set $bu_stop (i32.const 1))
    (return (f64.const 0))))
  (local.get $value))

;; The size class of an n-byte request.
(func $class (param $n i32) (result i32)
  (local $k i32)
  (if (i32.lt_u (local.get $n) (i32.const 8)) (then (local.set $n (i32.const 8))))
  ;; k = ceil(log2 n); the class is 2k, or 2k-1 when 3*2^(k-2) bytes suffice
  (local.set $k (i32.sub (i32.const 32) (i32.clz (i32.sub (local.get $n) (i32.const 1)))))
  (i32.sub (i32.shl (local.get $k) (i32.const 1))
           (i32.le_u (local.get $n) (i32.shl (i32.const 3) (i32.sub (local.get $k) (i32.const 2))))))

(func $class_size (param $c i32) (result i32)
  (if (result i32) (i32.and (local.get $c) (i32.const 1))
    (then (i32.shl (i32.const 3) (i32.shr_u (i32.sub (local.get $c) (i32.const 3)) (i32.const 1))))
    (else (i32.shl (i32.const 1) (i32.shr_u (local.get $c) (i32.const 1))))))

;; The smallest large class (64 KiB): from it on, blocks go on $big.
(global $LARGE i32 (i32.const 32))
;; Where the list of free large blocks starts (the head of class 32, which no longer has a list of
;; its own): the blocks in address order, each +0 the next, +4 its size in bytes. A block is its own
;; link, so a link is the head's address or a block's.
(global $big i32 (i32.const 128))

;; Move the top to `t`, growing the memory when it is past it.
(func $top_to (param $t i32)
  (local $need i32) (local $pages i32)
  (global.set $top (local.get $t))
  (local.set $pages (memory.size))
  (if (i32.gt_u (global.get $top) (i32.shl (local.get $pages) (i32.const 16))) (then
    ;; grow by what is needed, or by half the memory when that is more (an eighth past 64 MiB,
    ;; 1024 pages: the slack a grow leaves stays small on a large store, #555)
    (local.set $need (i32.shr_u (i32.add (i32.sub (global.get $top) (i32.shl (local.get $pages) (i32.const 16))) (i32.const 0xffff)) (i32.const 16)))
    (local.set $pages (i32.shr_u (local.get $pages) (select (i32.const 3) (i32.const 1) (i32.gt_u (local.get $pages) (i32.const 1024)))))
    (if (i32.lt_s (memory.grow (select (local.get $pages) (local.get $need) (i32.gt_u (local.get $pages) (local.get $need)))) (i32.const 0))
      (then (if (i32.lt_s (memory.grow (local.get $need)) (i32.const 0)) (then unreachable)))))))

(func $alloc (param $n i32) (result i32)
  (local $c i32) (local $head i32) (local $p i32)
  (local.set $c (call $class (local.get $n)))
  (if (i32.ge_u (local.get $c) (global.get $LARGE)) (then (return (call $alloc_big (call $class_size (local.get $c))))))
  (local.set $head (i32.shl (local.get $c) (i32.const 2)))
  (local.set $p (i32.load (local.get $head)))
  (if (local.get $p) (then
    (i32.store (local.get $head) (i32.load (local.get $p)))
    (return (local.get $p))))
  (local.set $p (global.get $top))
  (call $top_to (i32.add (local.get $p) (call $class_size (local.get $c))))
  (local.get $p))

;; A large block of `size` bytes (a class size): the first free one that fits, else from the top.
(func $alloc_big (param $size i32) (result i32)
  (local $at i32) (local $b i32) (local $bn i32)
  (local.set $at (global.get $big))
  (block $none
    (loop $scan
      (br_if $none (i32.eqz (local.tee $b (i32.load (local.get $at)))))
      (if (i32.ge_u (local.tee $bn (i32.load offset=4 (local.get $b))) (local.get $size)) (then
        (call $big_take (local.get $at) (local.get $b) (local.get $bn) (local.get $size))
        (return (local.get $b))))
      (local.set $at (local.get $b))
      (br $scan)))
  ;; (No free block ends at the top: $free_big gives such a block back.)
  (local.set $b (global.get $top))
  (call $top_to (i32.add (local.get $b) (local.get $size)))
  (local.get $b))

;; Take `size` bytes from the start of free block b (bn bytes, linked from `at`): what is left stays
;; on $big in its place, or, under 64 KiB, goes on the class lists in power-of-two pieces.
(func $big_take (param $at i32) (param $b i32) (param $bn i32) (param $size i32)
  (local $r i32) (local $p i32) (local $piece i32)
  (local.set $r (i32.sub (local.get $bn) (local.get $size)))
  (local.set $p (i32.add (local.get $b) (local.get $size)))
  (if (i32.ge_u (local.get $r) (i32.const 65536)) (then
    (i32.store (local.get $p) (i32.load (local.get $b)))
    (i32.store offset=4 (local.get $p) (local.get $r))
    (i32.store (local.get $at) (local.get $p))
    (return)))
  (i32.store (local.get $at) (i32.load (local.get $b)))
  (loop $pieces
    (if (i32.ge_u (local.get $r) (i32.const 8)) (then
      (local.set $piece (i32.shl (i32.const 1) (i32.sub (i32.const 31) (i32.clz (local.get $r)))))
      (call $free (local.get $p) (local.get $piece))
      (local.set $p (i32.add (local.get $p) (local.get $piece)))
      (local.set $r (i32.sub (local.get $r) (local.get $piece)))
      (br $pieces)))))

;; Put large block [p, p+n) on $big in address order, merged with its free neighbours; a block that
;; ends at the top gives it back.
(func $free_big (param $p i32) (param $n i32)
  (local $at i32) (local $prev i32) (local $next i32)
  (local.set $at (global.get $big))
  (local.set $prev (i32.const 0))
  (block $found
    (loop $scan
      (br_if $found (i32.eqz (local.tee $next (i32.load (local.get $at)))))
      (br_if $found (i32.gt_u (local.get $next) (local.get $p)))
      (local.set $prev (local.get $next))
      (local.set $at (local.get $next))
      (br $scan)))
  ;; the next block, when it follows this one: merged into it
  (if (i32.and (i32.ne (local.get $next) (i32.const 0)) (i32.eq (i32.add (local.get $p) (local.get $n)) (local.get $next))) (then
    (local.set $n (i32.add (local.get $n) (i32.load offset=4 (local.get $next))))
    (local.set $next (i32.load (local.get $next)))))
  ;; the previous block, when this one follows it: this one merged into it
  (if (i32.and (i32.ne (local.get $prev) (i32.const 0)) (i32.eq (i32.add (local.get $prev) (i32.load offset=4 (local.get $prev))) (local.get $p)))
    (then
      (local.set $p (local.get $prev))
      (local.set $n (i32.add (local.get $n) (i32.load offset=4 (local.get $prev))))
      ;; $at is the previous block's own link: find the link to it
      (local.set $at (global.get $big))
      (loop $back (if (i32.ne (i32.load (local.get $at)) (local.get $prev)) (then (local.set $at (i32.load (local.get $at))) (br $back))))))
  ;; at the top: given back (nothing free follows it)
  (if (i32.eq (i32.add (local.get $p) (local.get $n)) (global.get $top)) (then
    (i32.store (local.get $at) (local.get $next))
    (global.set $top (local.get $p))
    (return)))
  (i32.store (local.get $p) (local.get $next))
  (i32.store offset=4 (local.get $p) (local.get $n))
  (i32.store (local.get $at) (local.get $p)))

(func $alloc0 (param $n i32) (result i32)
  (local $p i32)
  (memory.fill (local.tee $p (call $alloc (local.get $n))) (i32.const 0) (local.get $n))
  (local.get $p))

(func $free (param $p i32) (param $n i32)
  (local $c i32) (local $head i32)
  (local.set $c (call $class (local.get $n)))
  (if (i32.ge_u (local.get $c) (global.get $LARGE)) (then (return (call $free_big (local.get $p) (call $class_size (local.get $c))))))
  (local.set $head (i32.shl (local.get $c) (i32.const 2)))
  (i32.store (local.get $p) (i32.load (local.get $head)))
  (i32.store (local.get $head) (local.get $p)))

;; Move the first `used` bytes of an n-byte block to a new m-byte block. (Not in place at the top: a
;; table grown there stays above the hole the one before it left, and every query raises the top.)
(func $realloc (param $p i32) (param $n i32) (param $m i32) (param $used i32) (result i32)
  (local $q i32)
  (memory.copy (local.tee $q (call $alloc (local.get $m))) (local.get $p) (local.get $used))
  (call $free (local.get $p) (local.get $n))
  (local.get $q))

;; --- input and result buffers ------------------------------------------------

(global $in (mut i32) (i32.const 0))
(global $in_cap (mut i32) (i32.const 0))
(global $res (mut i32) (i32.const 0))
(global $res_cap (mut i32) (i32.const 0))

(func (export "input") (param $len i32) (result i32)
  (if (i32.gt_u (local.get $len) (global.get $in_cap)) (then
    (if (global.get $in_cap) (then (call $free (global.get $in) (global.get $in_cap))))
    (global.set $in (call $alloc (local.get $len)))
    (global.set $in_cap (call $class_size (call $class (local.get $len))))))
  (global.get $in))

(func (export "result_ptr") (result i32) (global.get $res))

;; Make room for n result bytes; the previous results are not kept.
;; At least n bytes in the result buffer, its first `keep` bytes kept.
(func $res_grow (param $n i32) (param $keep i32)
  (local $cap i32)
  (if (i32.gt_u (local.get $n) (global.get $res_cap)) (then
    (local.set $cap (call $class_size (call $class (local.get $n))))
    (if (global.get $res_cap)
      (then (global.set $res (call $realloc (global.get $res) (global.get $res_cap) (local.get $n) (local.get $keep))))
      (else (global.set $res (call $alloc (local.get $n)))))
    (global.set $res_cap (local.get $cap)))))

(func $res_reserve (param $n i32)
  (if (i32.gt_u (local.get $n) (global.get $res_cap)) (then
    (if (global.get $res_cap) (then (call $free (global.get $res) (global.get $res_cap))))
    (global.set $res (call $alloc (local.get $n)))
    (global.set $res_cap (call $class_size (call $class (local.get $n)))))))

;; --- errors ------------------------------------------------------------------

(global $err_ptr (mut i32) (i32.const 0))
(global $err_len (mut i32) (i32.const 0))
(global $errbuf (mut i32) (i32.const 0))

(func (export "error_ptr") (result i32) (global.get $err_ptr))
(func (export "error_len") (result i32) (global.get $err_len))

;; Set the error message; returns -1 so callers can `(return (call $fail ...))`.
(func $fail (param $p i32) (param $n i32) (result i32)
  (global.set $err_ptr (local.get $p))
  (global.set $err_len (local.get $n))
  (i32.const -1))

;; --- bytes -------------------------------------------------------------------

(func $memeq (param $a i32) (param $b i32) (param $n i32) (result i32)
  (block $no
    (loop $words
      (if (i32.ge_u (local.get $n) (i32.const 8)) (then
        (br_if $no (i64.ne (i64.load (local.get $a)) (i64.load (local.get $b))))
        (local.set $a (i32.add (local.get $a) (i32.const 8)))
        (local.set $b (i32.add (local.get $b) (i32.const 8)))
        (local.set $n (i32.sub (local.get $n) (i32.const 8)))
        (br $words))))
    (loop $bytes
      (if (local.get $n) (then
        (br_if $no (i32.ne (i32.load8_u (local.get $a)) (i32.load8_u (local.get $b))))
        (local.set $a (i32.add (local.get $a) (i32.const 1)))
        (local.set $b (i32.add (local.get $b) (i32.const 1)))
        (local.set $n (i32.sub (local.get $n) (i32.const 1)))
        (br $bytes))))
    (return (i32.const 1)))
  (i32.const 0))

;; Write n in decimal at p; returns the end.
(func $utoa (param $p i32) (param $n i32) (result i32)
  (local $q i32) (local $end i32) (local $c i32)
  (local.set $q (local.get $p))
  (loop $digits
    (i32.store8 (local.get $q) (i32.add (i32.rem_u (local.get $n) (i32.const 10)) (i32.const '0')))
    (local.set $q (i32.add (local.get $q) (i32.const 1)))
    (br_if $digits (local.tee $n (i32.div_u (local.get $n) (i32.const 10)))))
  (local.set $end (local.get $q))
  ;; reverse in place
  (loop $rev
    (local.set $q (i32.sub (local.get $q) (i32.const 1)))
    (if (i32.lt_u (local.get $p) (local.get $q)) (then
      (local.set $c (i32.load8_u (local.get $p)))
      (i32.store8 (local.get $p) (i32.load8_u (local.get $q)))
      (i32.store8 (local.get $q) (local.get $c))
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (br $rev))))
  (local.get $end))

;; Lowercase n ASCII bytes in place.
(func $lower (param $p i32) (param $n i32)
  (local $c i32)
  (loop $l
    (if (local.get $n) (then
      (local.set $c (i32.load8_u (local.get $p)))
      (if (i32.lt_u (i32.sub (local.get $c) (i32.const 'A')) (i32.const 26))
        (then (i32.store8 (local.get $p) (i32.or (local.get $c) (i32.const 0x20)))))
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (local.set $n (i32.sub (local.get $n) (i32.const 1)))
      (br $l)))))

