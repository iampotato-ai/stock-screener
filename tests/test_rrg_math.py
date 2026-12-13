import pytest
from rrg_math import compute_jdk_rs, compute_quadrant

@pytest.mark.parametrize(
    "sector_return, bench_return, expected_rs",
    [
        # 1. Standard positive returns
        (10.0, 5.0, 104.76190476190476),
        # 2. Both returns equal
        (5.0, 5.0, 100.0),
        # 3. Negative returns
        (-10.0, -5.0, 94.73684210526316),
        # 4. Sector down, bench flat
        (-5.0, 0.0, 95.0),
        # 5. Sector up, bench down
        (5.0, -5.0, 110.52631578947368),
        # 6. Benchmark return is -100% (denom = 0.0 guard)
        (10.0, -100.0, 100.0),
        # 7. Missing inputs fallback
        (None, None, 100.0),
    ]
)
def test_compute_jdk_rs(sector_return, bench_return, expected_rs):
    rs = compute_jdk_rs(sector_return, bench_return)
    assert pytest.approx(rs) == expected_rs

@pytest.mark.parametrize(
    "jdk_rs, rs_momentum, expected_quadrant",
    [
        # 1. RS >= 100, Momentum >= 0 -> Leading
        (105.0, 1.2, "Leading"),
        (100.0, 0.0, "Leading"),
        # 2. RS >= 100, Momentum < 0 -> Weakening
        (102.5, -0.5, "Weakening"),
        (100.0, -0.01, "Weakening"),
        # 3. RS < 100, Momentum < 0 -> Lagging
        (98.0, -1.5, "Lagging"),
        (99.9, -0.01, "Lagging"),
        # 4. RS < 100, Momentum >= 0 -> Improving
        (97.5, 0.5, "Improving"),
        (99.9, 0.0, "Improving"),
        (0.0, 10.0, "Improving"),
    ]
)
def test_compute_quadrant(jdk_rs, rs_momentum, expected_quadrant):
    quad = compute_quadrant(jdk_rs, rs_momentum)
    assert quad == expected_quadrant


def test_calculate_backend_sector_scores_52w_fallback_and_none_safety():
    from app.api.v1.legacy_routes import calculate_backend_sector_scores

    universe = [
        {
            "sector": "Finance",
            "perf_w": 3.5,
            "perf_m": 12.0,
            "perf_3m": 18.0,
            "change": 1.2,
            "close": 98.0,
            "SMA21": 94.0,
            "SMA50": 90.0,
            "price_52_week_high": 100.0,
        },
        {
            "sector": "Finance",
            "perf_w": None,
            "perf_m": 8.0,
            "perf_3m": None,
            "change": None,
            "close": None,
            "SMA21": None,
            "SMA50": None,
            "price_52_week_high": None,
        },
        {
            "sector": "IT",
            "perf_w": -2.0,
            "perf_m": -4.0,
            "perf_3m": -6.0,
            "change": -0.8,
            "close": 70.0,
            "SMA21": 75.0,
            "SMA50": 80.0,
            "price52weekhigh": 100.0,
        },
    ]

    scores, _, _, _ = calculate_backend_sector_scores(universe)
    assert "Finance" in scores
    # Confirm raw price_52_week_high was counted cleanly (1/2 = 50% near high -> 7.5 leadership pts)
    # and None fields did not throw TypeError.
    assert scores["Finance"]["score"] > scores["IT"]["score"]
    assert scores["Finance"]["advances"] == 1
    assert scores["Finance"]["declines"] == 1


def test_rrg_snapshot_and_history_timeline_contract(client, initialized_db, monkeypatch, temp_db_path):
    import sys
    from datetime import datetime
    from app.api.v1 import legacy_routes

    mod = sys.modules[__name__]
    monkeypatch.setattr(mod, "db_path", temp_db_path, raising=False)
    monkeypatch.setattr(legacy_routes, "_rrg_snapped_today", None)

    sector_scores = {
        "Finance": {"count": 5, "avg1M": 10.0, "score": 78},
        "Technology Services": {"count": 4, "avg1M": -3.0, "score": 41},
        "Thin": {"count": 1, "avg1M": 15.0, "score": 90},  # count < 2 skipped
    }
    universe = [
        {"perf_m": 2.0},
        {"perf_m": 4.0},
    ]

    legacy_routes.snapshot_rrg_week(sector_scores, universe)

    resp = client.get("/api/rrg/history?weeks=12")
    assert resp.status_code == 200
    payload = resp.get_json()
    expected_week = datetime.now().strftime("%G-W%V")
    assert len(payload["frames"]) == 1
    assert payload["frames"][0]["week"] == expected_week

    sectors_by_name = {item["sector"]: item for item in payload["frames"][0]["sectors"]}
    assert set(sectors_by_name.keys()) == {"Finance", "Technology Services"}
    assert sectors_by_name["Finance"]["jdk_rs"] > 100.0
    assert sectors_by_name["Technology Services"]["jdk_rs"] < 100.0

    filtered = client.get("/api/rrg/history?weeks=12&sectors=Finance").get_json()
    assert len(filtered["frames"][0]["sectors"]) == 1
    assert filtered["frames"][0]["sectors"][0]["sector"] == "Finance"

    # Legacy unused duplicate endpoint should be retired
    retired = client.get("/api/rrg-history")
    assert retired.status_code == 404


def test_snapshot_ignores_same_day_duplicate_week_and_uses_delta1w_fallback(initialized_db, monkeypatch, temp_db_path):
    import sqlite3
    import sys
    from datetime import datetime, timezone
    from app.api.v1 import legacy_routes

    mod = sys.modules[__name__]
    monkeypatch.setattr(mod, "db_path", temp_db_path, raising=False)
    monkeypatch.setattr(legacy_routes, "_rrg_snapped_today", None)

    utc_today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    conn = sqlite3.connect(temp_db_path)
    # Seed a true historical week (higher RS for Finance -> now Weakening; higher RS for Energy -> now Lagging)
    conn.execute(
        "INSERT INTO rrg_history (week, sector, jdk_rs, jdk_rs_momentum, score, quadrant, snapped_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ("2025-W01", "Finance", 112.0, 2.0, 80, "Leading", "2025-01-03T10:30:00"),
    )
    conn.execute(
        "INSERT INTO rrg_history (week, sector, jdk_rs, jdk_rs_momentum, score, quadrant, snapped_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ("2025-W01", "Energy Minerals", 101.0, 0.5, 55, "Leading", "2025-01-03T10:30:00"),
    )
    # Seed a same-day older week format row that must NOT be used as yesterday/last-week baseline
    conn.execute(
        "INSERT INTO rrg_history (week, sector, jdk_rs, jdk_rs_momentum, score, quadrant, snapped_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ("2025-W99", "Finance", 106.7961, -5.2, 60, "Weakening", f"{utc_today}T08:00:00"),
    )
    conn.commit()
    conn.close()

    sector_scores = {
        "Finance": {"count": 5, "avg1M": 10.0, "delta1W": -1.2, "score": 60},
        "Energy Minerals": {"count": 4, "avg1M": -3.0, "delta1W": -2.5, "score": 20},
        "New Sector": {"count": 3, "avg1M": 6.0, "delta1W": -1.8, "score": 52},
    }
    universe = [{"perf_m": 3.0}]

    legacy_routes.snapshot_rrg_week(sector_scores, universe)

    iso_week = datetime.now().strftime("%G-W%V")
    conn = sqlite3.connect(temp_db_path)
    rows = {
        r[0]: (r[1], r[2])
        for r in conn.execute(
            "SELECT sector, jdk_rs_momentum, quadrant FROM rrg_history WHERE week = ?",
            (iso_week,),
        ).fetchall()
    }
    conn.close()

    assert rows["Finance"][0] < 0 and rows["Finance"][1] == "Weakening"
    assert rows["Energy Minerals"][0] < 0 and rows["Energy Minerals"][1] == "Lagging"
    assert rows["New Sector"][1] == "Weakening"
