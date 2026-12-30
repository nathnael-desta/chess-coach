#![no_std]

use core::panic::PanicInfo;

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[inline]
fn file_mask(f: u32) -> u64 {
    0x0101_0101_0101_0101u64 << f
}

fn knight_attacks(sq: u32) -> u64 {
    let f = (sq & 7) as i32;
    let r = (sq >> 3) as i32;
    let mut m = 0u64;
    for &(dr, df) in &[(2, 1), (2, -1), (-2, 1), (-2, -1), (1, 2), (1, -2), (-1, 2), (-1, -2)] {
        let nr = r + dr;
        let nf = f + df;
        if (0..=7).contains(&nr) && (0..=7).contains(&nf) {
            m |= 1u64 << (nr * 8 + nf);
        }
    }
    m
}

fn king_attacks(sq: u32) -> u64 {
    let f = (sq & 7) as i32;
    let r = (sq >> 3) as i32;
    let mut m = 0u64;
    for dr in -1..=1 {
        for df in -1..=1 {
            if dr == 0 && df == 0 {
                continue;
            }
            let nr = r + dr;
            let nf = f + df;
            if (0..=7).contains(&nr) && (0..=7).contains(&nf) {
                m |= 1u64 << (nr * 8 + nf);
            }
        }
    }
    m
}

fn pawn_attacks_bb(sq: u32, is_white: bool) -> u64 {
    let f = (sq & 7) as i32;
    let r = (sq >> 3) as i32;
    let nr = if is_white { r + 1 } else { r - 1 };
    if !(0..=7).contains(&nr) {
        return 0;
    }
    let mut m = 0u64;
    if f > 0 {
        m |= 1u64 << (nr * 8 + f - 1);
    }
    if f < 7 {
        m |= 1u64 << (nr * 8 + f + 1);
    }
    m
}

fn ray_attacks(sq: u32, occ: u64, dr: i32, df: i32) -> u64 {
    let mut r = (sq >> 3) as i32 + dr;
    let mut f = (sq & 7) as i32 + df;
    let mut m = 0u64;
    while (0..=7).contains(&r) && (0..=7).contains(&f) {
        let b = 1u64 << (r * 8 + f);
        m |= b;
        if occ & b != 0 {
            break;
        }
        r += dr;
        f += df;
    }
    m
}

fn bishop_attacks(sq: u32, occ: u64) -> u64 {
    ray_attacks(sq, occ, 1, 1)
        | ray_attacks(sq, occ, 1, -1)
        | ray_attacks(sq, occ, -1, 1)
        | ray_attacks(sq, occ, -1, -1)
}

fn rook_attacks(sq: u32, occ: u64) -> u64 {
    ray_attacks(sq, occ, 1, 0)
        | ray_attacks(sq, occ, -1, 0)
        | ray_attacks(sq, occ, 0, 1)
        | ray_attacks(sq, occ, 0, -1)
}

#[derive(Clone, Copy)]
struct Board {
    wp: u64, wn: u64, wb: u64, wr: u64, wq: u64, wk: u64,
    bp: u64, bn: u64, bb: u64, br: u64, bq: u64, bk: u64,
}

impl Board {
    fn piece_value_at(&self, sq: u32) -> i64 {
        let m = 1u64 << sq;
        if (self.wp | self.bp) & m != 0 { 1 }
        else if (self.wn | self.bn | self.wb | self.bb) & m != 0 { 3 }
        else if (self.wr | self.br) & m != 0 { 5 }
        else if (self.wq | self.bq) & m != 0 { 9 }
        else { 0 }
    }

    fn attacks_at(&self, sq: u32, occ: u64) -> u64 {
        let m = 1u64 << sq;
        if self.wp & m != 0 { pawn_attacks_bb(sq, true) }
        else if self.bp & m != 0 { pawn_attacks_bb(sq, false) }
        else if (self.wn | self.bn) & m != 0 { knight_attacks(sq) }
        else if (self.wb | self.bb) & m != 0 { bishop_attacks(sq, occ) }
        else if (self.wr | self.br) & m != 0 { rook_attacks(sq, occ) }
        else if (self.wq | self.bq) & m != 0 { bishop_attacks(sq, occ) | rook_attacks(sq, occ) }
        else if (self.wk | self.bk) & m != 0 { king_attacks(sq) }
        else { 0 }
    }

    fn count_attackers(&self, target: u32, mut side_occ: u64, occ: u64) -> i64 {
        let tbit = 1u64 << target;
        let mut c = 0i64;
        while side_occ != 0 {
            let sq = side_occ.trailing_zeros();
            side_occ &= side_occ - 1;
            if self.attacks_at(sq, occ) & tbit != 0 {
                c += 1;
            }
        }
        c
    }
}

#[no_mangle]
pub unsafe extern "C" fn analyze_fen_motifs(ptr: *const u8, len: usize) -> i64 {
    let bytes = core::slice::from_raw_parts(ptr, len);
    let mut bd = Board {
        wp: 0, wn: 0, wb: 0, wr: 0, wq: 0, wk: 0,
        bp: 0, bn: 0, bb: 0, br: 0, bq: 0, bk: 0,
    };
    let mut rank: i32 = 7;
    let mut file: i32 = 0;
    let mut i = 0usize;
    let mut white_to_move = true;

    while i < bytes.len() {
        let ch = bytes[i];
        i += 1;
        if ch == b' ' {
            if i < bytes.len() && bytes[i] == b'b' {
                white_to_move = false;
            }
            break;
        } else if ch == b'/' {
            rank -= 1;
            file = 0;
        } else if (b'1'..=b'8').contains(&ch) {
            file += (ch - b'0') as i32;
        } else {
            if !(0..=7).contains(&rank) || !(0..=7).contains(&file) {
                return 63;
            }
            let b = 1u64 << (rank * 8 + file);
            match ch {
                b'P' => bd.wp |= b,
                b'N' => bd.wn |= b,
                b'B' => bd.wb |= b,
                b'R' => bd.wr |= b,
                b'Q' => bd.wq |= b,
                b'K' => bd.wk |= b,
                b'p' => bd.bp |= b,
                b'n' => bd.bn |= b,
                b'b' => bd.bb |= b,
                b'r' => bd.br |= b,
                b'q' => bd.bq |= b,
                b'k' => bd.bk |= b,
                _ => return 63,
            }
            file += 1;
        }
    }

    let white_occ = bd.wp | bd.wn | bd.wb | bd.wr | bd.wq | bd.wk;
    let black_occ = bd.bp | bd.bn | bd.bb | bd.br | bd.bq | bd.bk;
    let occ = white_occ | black_occ;
    let piece_count = occ.count_ones() as i64;
    if piece_count == 0 || piece_count > 32 || bd.wk.count_ones() != 1 || bd.bk.count_ones() != 1 {
        return 63;
    }

    let (my_occ, opp_occ, my_p, opp_p, my_b, opp_b, my_k, opp_k, opp_q, opp_r) = if white_to_move {
        (white_occ, black_occ, bd.wp, bd.bp, bd.wb, bd.bb, bd.wk, bd.bk, bd.bq, bd.br)
    } else {
        (black_occ, white_occ, bd.bp, bd.wp, bd.bb, bd.wb, bd.bk, bd.wk, bd.wq, bd.wr)
    };

    let my_king_sq = my_k.trailing_zeros();
    let in_check = bd.count_attackers(my_king_sq, opp_occ, occ) > 0;

    let mut hanging_opp = 0i64;
    let mut rem = opp_occ & !opp_k;
    while rem != 0 {
        let sq = rem.trailing_zeros();
        rem &= rem - 1;
        if bd.count_attackers(sq, my_occ, occ) > 0 && bd.count_attackers(sq, opp_occ, occ) == 0 {
            hanging_opp += 1;
        }
    }

    let mut hanging_mine = 0i64;
    let mut rem = my_occ & !my_k;
    while rem != 0 {
        let sq = rem.trailing_zeros();
        rem &= rem - 1;
        if bd.count_attackers(sq, opp_occ, occ) > 0 && bd.count_attackers(sq, my_occ, occ) == 0 {
            hanging_mine += 1;
        }
    }

    let has_bishop_pair = my_b.count_ones() >= 2 && opp_b.count_ones() < 2;

    let all_pawns = bd.wp | bd.bp;
    let mut open_files_mask = 0u64;
    for f in 0..8 {
        if file_mask(f) & all_pawns == 0 {
            open_files_mask |= 1u64 << f;
        }
    }

    let mut isolated = 0i64;
    let mut passed = 0i64;
    let mut rem = my_p;
    while rem != 0 {
        let sq = rem.trailing_zeros();
        rem &= rem - 1;
        let f = sq & 7;
        let r = sq >> 3;
        let mut adj = 0u64;
        if f > 0 { adj |= file_mask(f - 1); }
        if f < 7 { adj |= file_mask(f + 1); }
        if adj & my_p == 0 { isolated += 1; }
        let span = adj | file_mask(f);
        let mut cands = span & opp_p;
        let mut blocked = false;
        while cands != 0 {
            let osq = cands.trailing_zeros();
            cands &= cands - 1;
            let orank = osq >> 3;
            if (white_to_move && orank > r) || (!white_to_move && orank < r) {
                blocked = true;
                break;
            }
        }
        if !blocked { passed += 1; }
    }

    let w_mat = bd.wp.count_ones() as i64 + (bd.wn.count_ones() + bd.wb.count_ones()) as i64 * 3 + bd.wr.count_ones() as i64 * 5 + bd.wq.count_ones() as i64 * 9;
    let b_mat = bd.bp.count_ones() as i64 + (bd.bn.count_ones() + bd.bb.count_ones()) as i64 * 3 + bd.br.count_ones() as i64 * 5 + bd.bq.count_ones() as i64 * 9;
    let mat_delta = if white_to_move { w_mat - b_mat } else { b_mat - w_mat };

    let center_bal: i64 = [27u32, 28, 35, 36]
        .iter()
        .map(|&s| bd.count_attackers(s, my_occ, occ) - bd.count_attackers(s, opp_occ, occ))
        .sum();

    let kf = my_king_sq & 7;
    let king_center = (3..=5).contains(&kf);

    let mut fork_like = false;
    let mut rem = my_occ & !my_k;
    while rem != 0 {
        let sq = rem.trailing_zeros();
        rem &= rem - 1;
        let mut hits = bd.attacks_at(sq, occ) & opp_occ;
        let mut valuable = 0i64;
        while hits != 0 {
            let tsq = hits.trailing_zeros();
            hits &= hits - 1;
            let tbit = 1u64 << tsq;
            if (opp_k | opp_q | opp_r) & tbit != 0 {
                valuable += 1;
            } else if bd.piece_value_at(tsq) >= 3 && bd.count_attackers(tsq, opp_occ, occ) == 0 {
                valuable += 1;
            }
        }
        if valuable >= 2 {
            fork_like = true;
            break;
        }
    }

    let ho = hanging_opp.min(31) as u64;
    let hm = hanging_mine.min(31) as u64;
    let mut out = piece_count as u64;
    if in_check { out |= 1 << 6; }
    if has_bishop_pair { out |= 1 << 7; }
    if king_center { out |= 1 << 8; }
    if fork_like { out |= 1 << 9; }
    out |= ho << 10;
    out |= hm << 15;
    out |= (isolated as u64) << 20;
    out |= (passed as u64) << 24;
    out |= ((mat_delta + 128) as u64) << 28;
    out |= ((center_bal + 128) as u64) << 36;
    out |= open_files_mask << 44;
    out as i64
}
