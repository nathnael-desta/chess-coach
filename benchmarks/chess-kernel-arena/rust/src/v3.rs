#![no_std]

use core::panic::PanicInfo;

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const NOT_A: u64 = 0xfefe_fefe_fefe_fefe;
const NOT_H: u64 = 0x7f7f_7f7f_7f7f_7f7f;
const NOT_AB: u64 = 0xfcfc_fcfc_fcfc_fcfc;
const NOT_GH: u64 = 0x3f3f_3f3f_3f3f_3f3f;
const CENTER_MASK: u64 = 0x0000_0018_1800_0000;
const MAIN_DIAG: u64 = 0x8040_2010_0804_0201;
const ANTI_DIAG: u64 = 0x0102_0408_1020_4080;
const FILE_A: u64 = 0x0101_0101_0101_0101;
const ABOVE_RANK_0: u64 = 0xffff_ffff_ffff_ff00;

#[inline(always)]
fn file_mask(f: u32) -> u64 { FILE_A << f }
#[inline(always)]
fn above_rank(r: u32) -> u64 { ABOVE_RANK_0 << (r << 3) }
#[inline(always)]
fn below_rank(r: u32) -> u64 { (1u64 << (r << 3)).wrapping_sub(1) }

#[inline(always)]
fn knight_att(b: u64) -> u64 {
    let l1 = (b >> 1) & NOT_H;
    let l2 = (b >> 2) & NOT_GH;
    let r1 = (b << 1) & NOT_A;
    let r2 = (b << 2) & NOT_AB;
    let h1 = l1 | r1;
    let h2 = l2 | r2;
    (h1 << 16) | (h1 >> 16) | (h2 << 8) | (h2 >> 8)
}

#[inline(always)]
fn king_att(b: u64) -> u64 {
    let l1 = (b >> 1) & NOT_H;
    let r1 = (b << 1) & NOT_A;
    let k1 = b | l1 | r1;
    (k1 << 8) | (k1 >> 8) | l1 | r1
}

#[inline(always)]
fn pos_ray(ray: u64, occ: u64) -> u64 {
    let blockers = ray & occ;
    if blockers == 0 { ray } else {
        let mask = 1u64 << blockers.trailing_zeros();
        ray & (mask | (mask - 1))
    }
}

#[inline(always)]
fn neg_ray(ray: u64, occ: u64) -> u64 {
    let blockers = ray & occ;
    if blockers == 0 { ray } else {
        let mask = 1u64 << (63 - blockers.leading_zeros());
        ray & !(mask - 1)
    }
}

#[inline(always)]
fn rook_att(sq: u32, occ: u64) -> u64 {
    let f = sq & 7;
    let rshift = (sq >> 3) << 3;
    let fm = FILE_A << f;
    let rm = 0xffu64 << rshift;
    pos_ray(fm & (ABOVE_RANK_0 << rshift), occ)
        | neg_ray(fm & ((1u64 << rshift) - 1), occ)
        | pos_ray(rm & (0xffff_ffff_ffff_fffeu64 << sq), occ)
        | neg_ray(rm & ((1u64 << sq) - 1), occ)
}

#[inline(always)]
fn bishop_att(sq: u32, occ: u64) -> u64 {
    let f = sq & 7;
    let r = sq >> 3;
    let rshift = r << 3;
    let above = ABOVE_RANK_0 << rshift;
    let below = (1u64 << rshift) - 1;
    let diag = if r >= f { MAIN_DIAG << ((r - f) << 3) } else { MAIN_DIAG >> ((f - r) << 3) };
    let s = r + f;
    let adiag = if s >= 7 { ANTI_DIAG << ((s - 7) << 3) } else { ANTI_DIAG >> ((7 - s) << 3) };
    pos_ray(diag & above, occ)
        | neg_ray(diag & below, occ)
        | pos_ray(adiag & above, occ)
        | neg_ray(adiag & below, occ)
}

#[no_mangle]
pub unsafe extern "C" fn analyze_fen_motifs(ptr: *const u8, len: usize) -> i64 {
    let bytes = core::slice::from_raw_parts(ptr, len);
    let (mut wp, mut wn, mut wb, mut wr, mut wq, mut wk) = (0u64, 0u64, 0u64, 0u64, 0u64, 0u64);
    let (mut bp, mut bn, mut bb, mut br, mut bq, mut bk) = (0u64, 0u64, 0u64, 0u64, 0u64, 0u64);

    let mut rank: i32 = 7;
    let mut file: i32 = 0;
    let mut i = 0usize;
    let mut white_to_move = true;

    while i < bytes.len() {
        let ch = bytes[i];
        i += 1;
        if ch == b' ' {
            if i < bytes.len() && bytes[i] == b'b' { white_to_move = false; }
            break;
        } else if ch == b'/' { rank -= 1; file = 0; }
        else if (b'1'..=b'8').contains(&ch) { file += (ch - b'0') as i32; }
        else {
            if !(0..=7).contains(&rank) || !(0..=7).contains(&file) { return 63; }
            let b = 1u64 << (rank * 8 + file);
            match ch {
                b'P' => wp |= b, b'N' => wn |= b, b'B' => wb |= b, b'R' => wr |= b, b'Q' => wq |= b, b'K' => wk |= b,
                b'p' => bp |= b, b'n' => bn |= b, b'b' => bb |= b, b'r' => br |= b, b'q' => bq |= b, b'k' => bk |= b,
                _ => return 63,
            }
            file += 1;
        }
    }

    let white_occ = wp | wn | wb | wr | wq | wk;
    let black_occ = bp | bn | bb | br | bq | bk;
    let occ = white_occ | black_occ;
    let piece_count = occ.count_ones() as u64;
    if piece_count == 0 || piece_count > 32 || wk.count_ones() != 1 || bk.count_ones() != 1 { return 63; }

    let (my_occ, opp_occ, my_p, my_n, my_b, my_r, my_q, my_k, opp_p, opp_n, opp_b, opp_r, opp_q, opp_k) =
        if white_to_move { (white_occ, black_occ, wp, wn, wb, wr, wq, wk, bp, bn, bb, br, bq, bk) }
        else { (black_occ, white_occ, bp, bn, bb, br, bq, bk, wp, wn, wb, wr, wq, wk) };

    let opp_high = opp_k | opp_q | opp_r;
    let opp_minor = opp_n | opp_b;
    let opp_hm = opp_high | opp_minor;

    let mut fork_like = false;
    let mut fork_p_cands = 0u64;
    let (mut fork_n_cands, mut fork_b_cands, mut fork_r_cands, mut fork_q_cands) = (0u64, 0u64, 0u64, 0u64);

    let (mut my_att, mut center_bal) = if white_to_move {
        let p_l = (my_p << 7) & NOT_H;
        let p_r = (my_p << 9) & NOT_A;
        if my_p & ((opp_high >> 7) & NOT_A) & ((opp_high >> 9) & NOT_H) != 0 { fork_like = true; }
        else { fork_p_cands = my_p & ((opp_hm >> 7) & NOT_A) & ((opp_hm >> 9) & NOT_H); }
        (p_l | p_r | king_att(my_k), ((p_l & CENTER_MASK).count_ones() + (p_r & CENTER_MASK).count_ones()) as i64)
    } else {
        let p_l = (my_p >> 9) & NOT_H;
        let p_r = (my_p >> 7) & NOT_A;
        if my_p & ((opp_high << 9) & NOT_A) & ((opp_high << 7) & NOT_H) != 0 { fork_like = true; }
        else { fork_p_cands = my_p & ((opp_hm << 9) & NOT_A) & ((opp_hm << 7) & NOT_H); }
        (p_l | p_r | king_att(my_k), ((p_l & CENTER_MASK).count_ones() + (p_r & CENTER_MASK).count_ones()) as i64)
    };
    center_bal += (king_att(my_k) & CENTER_MASK).count_ones() as i64;

    let mut rem = my_n;
    while rem != 0 {
        let m = 1u64 << rem.trailing_zeros(); rem &= rem - 1;
        let att = knight_att(m); my_att |= att;
        center_bal += (att & CENTER_MASK).count_ones() as i64;
        if !fork_like {
            if (att & opp_high).count_ones() >= 2 { fork_like = true; }
            else if (att & opp_hm).count_ones() >= 2 { fork_n_cands |= m; }
        }
    }
    rem = my_b;
    while rem != 0 {
        let sq = rem.trailing_zeros(); let m = 1u64 << sq; rem &= rem - 1;
        let att = bishop_att(sq, occ); my_att |= att;
        center_bal += (att & CENTER_MASK).count_ones() as i64;
        if !fork_like {
            if (att & opp_high).count_ones() >= 2 { fork_like = true; }
            else if (att & opp_hm).count_ones() >= 2 { fork_b_cands |= m; }
        }
    }
    rem = my_r;
    while rem != 0 {
        let sq = rem.trailing_zeros(); let m = 1u64 << sq; rem &= rem - 1;
        let att = rook_att(sq, occ); my_att |= att;
        center_bal += (att & CENTER_MASK).count_ones() as i64;
        if !fork_like {
            if (att & opp_high).count_ones() >= 2 { fork_like = true; }
            else if (att & opp_hm).count_ones() >= 2 { fork_r_cands |= m; }
        }
    }
    rem = my_q;
    while rem != 0 {
        let sq = rem.trailing_zeros(); let m = 1u64 << sq; rem &= rem - 1;
        let att = bishop_att(sq, occ) | rook_att(sq, occ); my_att |= att;
        center_bal += (att & CENTER_MASK).count_ones() as i64;
        if !fork_like {
            if (att & opp_high).count_ones() >= 2 { fork_like = true; }
            else if (att & opp_hm).count_ones() >= 2 { fork_q_cands |= m; }
        }
    }

    let mut opp_att = if white_to_move {
        let p_l = (opp_p >> 9) & NOT_H; let p_r = (opp_p >> 7) & NOT_A;
        center_bal -= ((p_l & CENTER_MASK).count_ones() + (p_r & CENTER_MASK).count_ones()) as i64;
        p_l | p_r | king_att(opp_k)
    } else {
        let p_l = (opp_p << 7) & NOT_H; let p_r = (opp_p << 9) & NOT_A;
        center_bal -= ((p_l & CENTER_MASK).count_ones() + (p_r & CENTER_MASK).count_ones()) as i64;
        p_l | p_r | king_att(opp_k)
    };
    center_bal -= (king_att(opp_k) & CENTER_MASK).count_ones() as i64;

    rem = opp_n;
    while rem != 0 {
        let att = knight_att(1u64 << rem.trailing_zeros()); rem &= rem - 1;
        opp_att |= att; center_bal -= (att & CENTER_MASK).count_ones() as i64;
    }
    rem = opp_b;
    while rem != 0 {
        let att = bishop_att(rem.trailing_zeros(), occ); rem &= rem - 1;
        opp_att |= att; center_bal -= (att & CENTER_MASK).count_ones() as i64;
    }
    rem = opp_r;
    while rem != 0 {
        let att = rook_att(rem.trailing_zeros(), occ); rem &= rem - 1;
        opp_att |= att; center_bal -= (att & CENTER_MASK).count_ones() as i64;
    }
    rem = opp_q;
    while rem != 0 {
        let sq = rem.trailing_zeros(); rem &= rem - 1;
        let att = bishop_att(sq, occ) | rook_att(sq, occ);
        opp_att |= att; center_bal -= (att & CENTER_MASK).count_ones() as i64;
    }

    if !fork_like && (fork_p_cands | fork_n_cands | fork_b_cands | fork_r_cands | fork_q_cands) != 0 {
        let valuable_mask = opp_high | (opp_minor & !opp_att);
        if fork_p_cands != 0 {
            if white_to_move {
                if fork_p_cands & ((valuable_mask >> 7) & NOT_A) & ((valuable_mask >> 9) & NOT_H) != 0 { fork_like = true; }
            } else if fork_p_cands & ((valuable_mask << 9) & NOT_A) & ((valuable_mask << 7) & NOT_H) != 0 { fork_like = true; }
        }
        rem = fork_n_cands;
        while !fork_like && rem != 0 {
            let m = 1u64 << rem.trailing_zeros(); rem &= rem - 1;
            if (knight_att(m) & valuable_mask).count_ones() >= 2 { fork_like = true; }
        }
        rem = fork_b_cands;
        while !fork_like && rem != 0 {
            let sq = rem.trailing_zeros(); rem &= rem - 1;
            if (bishop_att(sq, occ) & valuable_mask).count_ones() >= 2 { fork_like = true; }
        }
        rem = fork_r_cands;
        while !fork_like && rem != 0 {
            let sq = rem.trailing_zeros(); rem &= rem - 1;
            if (rook_att(sq, occ) & valuable_mask).count_ones() >= 2 { fork_like = true; }
        }
        rem = fork_q_cands;
        while !fork_like && rem != 0 {
            let sq = rem.trailing_zeros(); rem &= rem - 1;
            if ((bishop_att(sq, occ) | rook_att(sq, occ)) & valuable_mask).count_ones() >= 2 { fork_like = true; }
        }
    }

    let in_check = (my_k & opp_att) != 0;
    let hanging_opp = ((opp_occ ^ opp_k) & my_att & !opp_att).count_ones() as u64;
    let hanging_mine = ((my_occ ^ my_k) & opp_att & !my_att).count_ones() as u64;
    let has_bishop_pair = my_b.count_ones() >= 2 && opp_b.count_ones() < 2;

    let all_pawns = wp | bp;
    let mut open_files_mask = 0u64;
    for f in 0..8 { if file_mask(f) & all_pawns == 0 { open_files_mask |= 1u64 << f; } }

    let mut isolated = 0u64;
    let mut passed = 0u64;
    rem = my_p;
    while rem != 0 {
        let sq = rem.trailing_zeros(); rem &= rem - 1;
        let f = sq & 7; let r = sq >> 3;
        let mut adj = 0u64;
        if f > 0 { adj |= file_mask(f - 1); }
        if f < 7 { adj |= file_mask(f + 1); }
        if adj & my_p == 0 { isolated += 1; }
        let front = if white_to_move { above_rank(r) } else { below_rank(r) };
        if (adj | file_mask(f)) & front & opp_p == 0 { passed += 1; }
    }

    let w_mat = wp.count_ones() as i64 + (wn.count_ones() + wb.count_ones()) as i64 * 3 + wr.count_ones() as i64 * 5 + wq.count_ones() as i64 * 9;
    let b_mat = bp.count_ones() as i64 + (bn.count_ones() + bb.count_ones()) as i64 * 3 + br.count_ones() as i64 * 5 + bq.count_ones() as i64 * 9;
    let mat_delta = if white_to_move { w_mat - b_mat } else { b_mat - w_mat };

    let kf = my_k.trailing_zeros() & 7;
    let king_center = (3..=5).contains(&kf);

    let mut out = piece_count;
    if in_check { out |= 1 << 6; }
    if has_bishop_pair { out |= 1 << 7; }
    if king_center { out |= 1 << 8; }
    if fork_like { out |= 1 << 9; }
    out |= hanging_opp.min(31) << 10;
    out |= hanging_mine.min(31) << 15;
    out |= isolated << 20;
    out |= passed << 24;
    out |= ((mat_delta + 128) as u64) << 28;
    out |= ((center_bal + 128) as u64) << 36;
    out |= open_files_mask << 44;
    out as i64
}
