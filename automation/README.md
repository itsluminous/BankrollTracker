# Bank balance automation (desktop)

An older desktop script that reads bank balances and FDs, then uploads them to Balance Tracker.
The Android app's in-app bank refresh does the same job. This script stays for desktop use.

## Setup

1. Install the dependencies:
   ```bash
   pip install -r requirements.txt
   playwright install chromium
   ```
2. Copy the example config:
   ```bash
   cp config.example.json config.json
   ```
3. Edit `config.json`:
   - the Supabase URL and anon key, as in your Balance Tracker `.env.local`
   - your Balance Tracker email and password
   - one entry per bank login: a unique `id`, the bank `name`, the holder, the username, the password and the accounts.
4. Encrypt the config. This deletes the plain `config.json`:
   ```bash
   python crypto_config.py encrypt
   ```

`run.py` reads `config.json.enc`.
If only a plain `config.json` is there, it uses it and warns you.

## Bank scripts

`run.py` runs one script per bank login: `recordings/<name>.py`, where `<name>` is the bank `name` in the config.
The repository has `recordings/HDFC.py` and `recordings/PNB.py`.

Each script:

- reads `BANK_USERNAME`, `BANK_PASSWORD`, `BANK_ID` and `OUTPUT_FILE` from its environment
- opens the bank in a visible browser
- waits while you type the OTP or CAPTCHA in the browser, then press Enter in the terminal
- writes the balances and FDs it read to `OUTPUT_FILE` as JSON.

To write a script for another bank, record the login and the pages with Playwright:

```bash
npx playwright codegen https://now.hdfc.bank.in/retail-app/dashboard
```

1. Log in, and handle the OTP or CAPTCHA by hand.
2. Open the balance page, then the FD page.
3. Copy the generated Python code into `recordings/<name>.py`.
4. Change it to read the environment variables above and to write `OUTPUT_FILE`. Use `HDFC.py` as the example.

## Running

```bash
python run.py
```

1. It asks for the config password.
2. If today's output file has data already, it shows which logins are done. You can fetch the missing ones only, all of them, or quit.
3. It runs each bank script. The browser opens. You type the OTP or CAPTCHA there, then press Enter in the terminal.
4. It saves the results to `output/YYYY-MM-DD.json`.
5. It asks whether to upload to Balance Tracker.

To upload today's file without opening any bank:

```bash
python run.py --upload-only
```

The upload signs in with your Balance Tracker email and password.
It replaces every account of that day with the accounts in the file.

## Output format

`output/2026-02-21.json`:

```json
{
  "date": "2026-02-21",
  "accounts": [
    {
      "holder_name": "John Doe",
      "bank_name": "HDFC Bank",
      "account_number": "XXXX1234",
      "balance": 150000,
      "fds": [
        {"principal": 100000, "maturity_date": "2027-01-15"}
      ]
    }
  ]
}
```

## Tips

- The browser is visible by default, so you can see and answer the OTP and CAPTCHA.
- Test each bank script on its own first.
- Keep `config.json` and `config.json.enc` private. They hold your bank and Balance Tracker passwords. Git ignores both.
