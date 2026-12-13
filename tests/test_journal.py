import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import create_app

app = create_app()
app.testing = True
client = app.test_client()

if __name__ == '__main__':
    print("Testing Journal API...")

    # Test 1: Get journal
    print("\n1. Getting journal:")
    response = client.get('/api/v1/journal')
    print('Status Code:', response.status_code)
    data = response.get_json()
    print('Response:', data)
    if isinstance(data, dict) and 'data' in data:
        journal_data = data['data']
        print('Number of entries:', len(journal_data) if isinstance(journal_data, list) else 'Not a list')
    elif isinstance(data, list):
        journal_data = data
        print('Number of entries:', len(journal_data))
    else:
        journal_data = []
        print('Unexpected response format')

    # Test 2: Create a journal entry
    print("\n2. Creating a journal entry:")
    entry_data = {
        "id": "trade-001",
        "ticker": "AAPL",
        "name": "Apple Inc.",
        "date": "2026-06-15",
        "setupLabel": "Breakout",
        "swingband": "150-170",
        "entry": 155.0,
        "stop": 150.0,
        "target1": 160.0,
        "target2": 165.0,
        "target3": 170.0,
        "riskAmount": 5.0,
        "qty": 10,
        "status": "open"
    }
    response = client.post('/api/v1/journal', json=entry_data)
    print('Status Code:', response.status_code)
    data = response.get_json()
    print('Response:', data)

    # Test 3: Get journal to see the entry
    print("\n3. Getting journal after creating entry:")
    response = client.get('/api/v1/journal')
    print('Status Code:', response.status_code)
    data = response.get_json()
    print('Response:', data)
    if isinstance(data, dict) and 'data' in data:
        journal_data = data['data']
        print('Number of entries:', len(journal_data) if isinstance(journal_data, list) else 'Not a list')
    elif isinstance(data, list):
        journal_data = data
        print('Number of entries:', len(journal_data))
    else:
        journal_data = []
        print('Unexpected response format')

    # Test 4: Create another entry
    print("\n4. Creating another journal entry:")
    entry_data2 = {
        "id": "trade-002",
        "ticker": "GOOGL",
        "name": "Alphabet Inc.",
        "date": "2026-06-14",
        "setupLabel": "Pullback",
        "swingband": "2500-2700",
        "entry": 2600.0,
        "stop": 2550.0,
        "target1": 2650.0,
        "target2": 2700.0,
        "target3": 2750.0,
        "riskAmount": 50.0,
        "qty": 2,
        "status": "open"
    }
    response = client.post('/api/v1/journal', json=entry_data2)
    print('Status Code:', response.status_code)
    data = response.get_json()
    print('Response:', data)

    # Test 5: Get journal to see both entries
    print("\n5. Getting journal after creating second entry:")
    response = client.get('/api/v1/journal')
    print('Status Code:', response.status_code)
    data = response.get_json()
    print('Response:', data)
    if isinstance(data, dict) and 'data' in data:
        journal_data = data['data']
        print('Number of entries:', len(journal_data) if isinstance(journal_data, list) else 'Not a list')
        if isinstance(journal_data, list) and len(journal_data) > 0:
            print('First entry:', journal_data[0])
    elif isinstance(data, list):
        journal_data = data
        print('Number of entries:', len(journal_data))
        if len(journal_data) > 0:
            print('First entry:', journal_data[0])
    else:
        journal_data = []
        print('Unexpected response format')

    # Test 6: Update the first entry (add exit price to trigger P&L calculation)
    print("\n6. Updating first entry with exit price:")
    update_data = {
        "exitPrice": 160.0,
        "exitDate": "2026-06-16"
    }
    response = client.put('/api/v1/journal/trade-001', json=update_data)
    print('Status Code:', response.status_code)
    data = response.get_json()
    print('Response:', data)

    # Test 7: Get journal to see the updated entry with P&L
    print("\n7. Getting journal after updating first entry:")
    response = client.get('/api/v1/journal')
    print('Status Code:', response.status_code)
    data = response.get_json()
    print('Response:', data)
    journal_data = []
    if isinstance(data, dict) and 'data' in data:
        journal_data = data['data']
    elif isinstance(data, list):
        journal_data = data

    if isinstance(journal_data, list):
        for entry in journal_data:
            if entry.get('id') == 'trade-001':
                print('Updated entry:', entry)
                break

    # Test 8: Try to create duplicate entry (should fail)
    print("\n8. Trying to create duplicate entry:")
    response = client.post('/api/v1/journal', json=entry_data)
    print('Status Code:', response.status_code)
    data = response.get_json()
    print('Response:', data)

    # Test 9: Delete the second entry
    print("\n9. Deleting second entry:")
    response = client.delete('/api/v1/journal/trade-002')
    print('Status Code:', response.status_code)
    data = response.get_json()
    print('Response:', data)

    # Test 10: Get journal to see the entry deleted
    print("\n10. Getting journal after deleting second entry:")
    response = client.get('/api/v1/journal')
    print('Status Code:', response.status_code)
    data = response.get_json()
    print('Response:', data)
    if isinstance(data, dict) and 'data' in data:
        journal_data = data['data']
        print('Number of entries:', len(journal_data) if isinstance(journal_data, list) else 'Not a list')
    elif isinstance(data, list):
        journal_data = data
        print('Number of entries:', len(journal_data))
    else:
        journal_data = []
        print('Unexpected response format')

    print("\nJournal API test completed.")


import pytest
from app import create_app
from app.extensions import db


@pytest.fixture
def journal_client(temp_db_path):
    """Isolated Flask test client with SQLAlchemy trade_journal table created."""
    test_app = create_app('testing', overrides={
        'DATABASE': temp_db_path,
        'SQLALCHEMY_DATABASE_URI': f'sqlite:///{temp_db_path}',
        'SQLALCHEMY_TRACK_MODIFICATIONS': False,
        'TESTING': True,
    })
    with test_app.app_context():
        db.create_all()
        yield test_app.test_client()
        db.session.remove()
        try:
            db.engine.dispose()
        except Exception:
            pass


def test_update_preserves_granular_exit_status(journal_client):
    """PUT /api/v1/journal/<id> with explicit outcome status preserves hit-t1 / stopped instead of clobbering to closed."""
    create_resp = journal_client.post('/api/v1/journal', json={
        'id': 'trade-status-preserve',
        'ticker': 'INFY',
        'name': 'Infosys Ltd',
        'date': '2026-04-01',
        'setupLabel': 'Breakout',
        'swingband': 'Strong Uptrend',
        'entry': 1500.0,
        'stop': 1450.0,
        'target1': 1575.0,
        'target2': 1600.0,
        'target3': 1650.0,
        'riskAmount': 5000.0,
        'qty': 100,
        'status': 'open',
    })
    assert create_resp.status_code in (200, 201)

    upd_resp = journal_client.put('/api/v1/journal/trade-status-preserve', json={
        'exitPrice': 1575.0,
        'exitDate': '2026-04-05',
        'status': 'hit-t1',
    })
    assert upd_resp.status_code == 200

    list_resp = journal_client.get('/api/v1/journal')
    items = list_resp.get_json()
    if isinstance(items, dict) and 'data' in items:
        items = items['data']
    matched = [t for t in items if t['id'] == 'trade-status-preserve']
    assert len(matched) == 1
    assert matched[0]['status'] == 'hit-t1'
    assert matched[0]['pnl'] == 7500.0
    assert matched[0]['rAchieved'] == 1.5


def test_update_defaults_open_to_closed_when_exit_price_given(journal_client):
    """PUT /api/v1/journal/<id> with exitPrice and omitted/open status normalizes to closed."""
    journal_client.post('/api/v1/journal', json={
        'id': 'trade-default-close',
        'ticker': 'TCS',
        'name': 'TCS Ltd',
        'date': '2026-04-01',
        'setupLabel': 'Pullback',
        'swingband': 'Neutral',
        'entry': 3000.0,
        'stop': 2900.0,
        'target1': 3150.0,
        'target2': 3200.0,
        'target3': 3300.0,
        'riskAmount': 5000.0,
        'qty': 50,
        'status': 'open',
    })
    upd_resp = journal_client.put('/api/v1/journal/trade-default-close', json={
        'exitPrice': 3150.0,
        'exitDate': '2026-04-06',
    })
    assert upd_resp.status_code == 200

    payload = journal_client.get('/api/v1/journal').get_json()
    items = payload['data'] if isinstance(payload, dict) and 'data' in payload else payload
    matched = [t for t in items if t['id'] == 'trade-default-close']
    assert len(matched) == 1
    assert matched[0]['status'] == 'closed'


def test_reopen_clears_exit_metrics(journal_client):
    """Reopening a closed trade clears exitPrice, exitDate, pnl, and rAchieved cleanly."""
    journal_client.post('/api/v1/journal', json={
        'id': 'trade-reopen',
        'ticker': 'RELIANCE',
        'name': 'Reliance Industries',
        'date': '2026-04-01',
        'setupLabel': 'Trend',
        'swingband': 'Bullish',
        'entry': 2500.0,
        'stop': 2400.0,
        'target1': 2650.0,
        'target2': 2700.0,
        'target3': 2800.0,
        'riskAmount': 5000.0,
        'qty': 50,
        'status': 'open',
    })
    journal_client.put('/api/v1/journal/trade-reopen', json={'exitPrice': 2400.0, 'exitDate': '2026-04-03', 'status': 'stopped'})
    reopen_resp = journal_client.put('/api/v1/journal/trade-reopen', json={'status': 'open', 'exitPrice': None})
    assert reopen_resp.status_code == 200

    payload = journal_client.get('/api/v1/journal').get_json()
    items = payload['data'] if isinstance(payload, dict) and 'data' in payload else payload
    matched = [t for t in items if t['id'] == 'trade-reopen']
    assert len(matched) == 1
    assert matched[0]['status'] == 'open'
    assert matched[0]['exitPrice'] is None
    assert matched[0]['pnl'] is None
    assert matched[0]['rAchieved'] is None