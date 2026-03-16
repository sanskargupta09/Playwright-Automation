---
pdf_options:
  margin: 30mm 20mm
  headerTemplate: '<div style="width:100%;font-size:8px;color:#999;text-align:right;padding-right:20mm;">Restroworks — Cash Drawer Setup Guide</div>'
  footerTemplate: '<div style="width:100%;font-size:8px;color:#999;text-align:center;">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>'
  displayHeaderFooter: true
---

<style>
  body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; color: #2d2d2d; line-height: 1.7; }
  h1 { color: #1a1a2e; border-bottom: none; }
  h2 { color: #16213e; margin-top: 30px; }
  h3 { color: #e94560; }
  table { border-collapse: collapse; width: 100%; margin: 12px 0; }
  th { background: #1a1a2e; color: white; padding: 10px 14px; text-align: left; }
  td { padding: 10px 14px; border-bottom: 1px solid #e0e0e0; }
  tr:nth-child(even) { background: #f8f9fa; }
  blockquote { background: #fff3cd; border-left: 4px solid #ffc107; padding: 12px 16px; margin: 16px 0; border-radius: 0 8px 8px 0; }
  code { background: #f0f0f0; padding: 2px 6px; border-radius: 4px; font-size: 0.9em; }
  hr { border: none; height: 2px; background: linear-gradient(to right, #e94560, #6366f1, #06b6d4, #22c55e); margin: 30px 0; border-radius: 2px; }
  .step-badge { display: inline-block; background: linear-gradient(135deg, #e94560, #6366f1); color: white; width: 36px; height: 36px; border-radius: 50%; text-align: center; line-height: 36px; font-weight: bold; font-size: 16px; margin-right: 10px; vertical-align: middle; }
  .step-title { font-size: 20px; color: #1a1a2e; font-weight: 700; vertical-align: middle; }
  .info-box { background: #e8f4fd; border-left: 4px solid #2196f3; padding: 12px 16px; margin: 16px 0; border-radius: 0 8px 8px 0; }
  .warning-box { background: #fff3cd; border-left: 4px solid #ff9800; padding: 12px 16px; margin: 16px 0; border-radius: 0 8px 8px 0; }
  .success-box { background: #e8f5e9; border-left: 4px solid #4caf50; padding: 12px 16px; margin: 16px 0; border-radius: 0 8px 8px 0; }
  .error-box { background: #ffebee; border-left: 4px solid #e94560; padding: 12px 16px; margin: 16px 0; border-radius: 0 8px 8px 0; }
  .checklist { background: #f8f9fa; border: 1px solid #e0e0e0; border-radius: 8px; padding: 16px 20px; margin: 16px 0; }
</style>

<div align="center" style="margin-bottom: 10px;">
  <img src="restroworks-official-logo.png" alt="Restroworks" width="90" />
  <h2 style="margin-top:6px; margin-bottom:0; letter-spacing:3px; color:#1a1a2e;">RESTROWORKS</h2>
  <h1 style="margin-top:8px; font-size:28px; color:#16213e;">Posiflex USB Cash Drawer — Setup Guide</h1>
  <p style="color:#666; font-size:14px;">A step-by-step guide for setting up a Posiflex USB Cash Drawer on a Windows machine.</p>
</div>

---

<div class="checklist">

## What You Will Need

- A Windows 10 or Windows 11 computer
- A Posiflex USB Cash Drawer with its USB cable
- Internet access (to download the driver)
- Administrator access on the computer
- 7-Zip or WinRAR software (to extract the downloaded file)
  - If not installed, download 7-Zip from [https://www.7-zip.org](https://www.7-zip.org)

</div>

---

<div><span class="step-badge">1</span><span class="step-title">Connect the Cash Drawer</span></div>

1. Take the USB cable that came with the cash drawer
2. Plug one end into the cash drawer if not inbuilt
3. Plug the other end into any available USB port on the computer
4. Wait a few seconds for Windows to detect the device
5. You may hear a sound or see a notification saying "Device connected"

<div class="info-box">
<strong>Note:</strong> If the cash drawer connects through a receipt printer (via an RJ12 cable into the printer's DK port), make sure the printer is powered on and connected first.
</div>

---

<div><span class="step-badge">2</span><span class="step-title">Download the Posiflex OPOS Driver</span></div>

1. Open a web browser (Chrome, Edge, etc.)
2. Go to: [https://www.posiflex.com/document/OPOS-driver/](https://www.posiflex.com/document/OPOS-driver/)
3. Download the latest **OPOS Driver** (look for the most recent version, e.g., v1.3.6.5)
4. Save the file to your **Downloads** folder
5. The file will be a `.rar` file (e.g., `OPOS_E1365_25120908881.rar`)

---

<div><span class="step-badge">3</span><span class="step-title">Extract the Downloaded File</span></div>

1. Go to your **Downloads** folder
2. Find the downloaded `.rar` file
3. Right-click on it
4. Select **7-Zip > Extract Here** (or **Extract to OPOS_E1365...**)
5. Wait for the extraction to finish
6. You should now see a folder called `OPOS_E1365` and a PDF guide

---

<div><span class="step-badge">4</span><span class="step-title">Install the OPOS Driver</span></div>

1. Open the extracted `OPOS_E1365` folder
2. Find the file called **Setup.exe**
3. Right-click on **Setup.exe** and select **Run as administrator**
4. If Windows asks "Do you want to allow this app to make changes?" — click **Yes**
5. The installer wizard will open:
   - Click **Next** on the welcome screen
   - On the **Select Components** screen:
     - Make sure **Cash Drawer** is checked (ticked)
     - You can uncheck other items if you don't need them
   - Click **Next**
   - If a **"Locked File Detected"** message appears — click **Ignore**
   - Click **Next** until the installation finishes
   - Click **Finish**

<div class="warning-box">
<strong>Important:</strong> Restart the computer after installation — this is required for the driver to work properly.
</div>

---

<div><span class="step-badge">5</span><span class="step-title">Configure the Cash Drawer</span></div>

After the computer restarts:

1. Click the **Start** button (Windows icon at the bottom-left)
2. Search for **"Posiflex OPOS"** or navigate to:
   - `C:\Program Files (x86)\Posiflex Inc.\Posiflex OPOS Control\Manager\`
3. Right-click on **OPOSAdmin.exe** and select **Run as administrator**
4. The **Posiflex OPOS Control Manager** window will open
5. On the left side, click **CR-Cash Drawer** under Device Class
6. Fill in the fields on the right side:

   | Field             | What to Select / Enter |
   |-------------------|------------------------|
   | Device Class      | CR-Cash Drawer         |
   | Device Model      | CR-Cash Drawer         |
   | Device Name       | CashDrawer             |
   | Drawer Open Code  | 8-Drawer7              |
   | Port / IP addr    | USB                    |
   | Logical Name      | **posist**             |

7. Click the **Add Device** button at the bottom
   - If the device already exists, click **Update Device** instead
8. Make sure the cash drawer is physically plugged in via USB
9. Click **CheckHealth** to test

<div class="success-box">
<strong>Success:</strong> If CheckHealth says "OK" or the drawer clicks/opens — the setup is successful!
</div>

10. Click **Close**

---

<div><span class="step-badge">6</span><span class="step-title">Verify Everything is Working</span></div>

1. Make sure the cash drawer is plugged in via USB
2. Make sure the POS application is running
3. Try opening the cash drawer from the POS application
4. The cash drawer should open when triggered

<div class="success-box">
<strong>Done!</strong> The cash drawer is now set up and ready to use.
</div>

---

## Troubleshooting

If something goes wrong, follow these steps in order:

<div class="error-box">

### Problem: Cash drawer does not respond at all

</div>

1. **Check the USB cable**
   - Unplug the USB cable from the computer
   - Plug it back in firmly
   - Try a different USB port on the computer
   - If possible and not inbuilt, try a different USB cable

2. **Check Device Manager**
   - Press **Windows key + X** on your keyboard
   - Select **Device Manager** from the menu
   - Look under **Universal Serial Bus controllers** or **Ports (COM & LPT)**
   - You should see a Posiflex device listed
   - If you see a yellow warning triangle on any device, the driver is not installed correctly — reinstall from Step 4

3. **Restart the Posiflex background service**
   - Press **Windows key + R** on your keyboard
   - Type `services.msc` and press **Enter**
   - Scroll down and look for any service with "Posiflex" or "TPHKLOAD" in the name
   - Right-click on it and select **Restart**
   - If it is not running, right-click and select **Start**

4. **Check if tposd is running**
   - Press **Ctrl + Shift + Esc** to open Task Manager
   - Click the **Details** tab
   - Look for **tposd.exe** in the list, username should be admin profile name
   - If it is not there, restart the computer

<div class="error-box">

### Problem: "Failed to set property DeviceEnabled" error

</div>

This means the software cannot talk to the cash drawer hardware.

1. Make sure the cash drawer is physically plugged in via USB
2. Check Device Manager for the Posiflex device (see above)
3. Open the OPOS Control Manager and click **CheckHealth**
4. If CheckHealth fails, try restarting the computer

<div class="error-box">

### Problem: "ClaimDevice timed out" error

</div>

This means another program is already using the cash drawer.

1. Close any other POS application that might be using the cash drawer
2. Restart the computer to release all connections
3. Try again

<div class="error-box">

### Problem: Cash drawer opens but the POS app does not detect it

</div>

1. Open the OPOS Control Manager (Step 5)
2. Make sure the **Logical Name** is set to exactly **posist** (lowercase, no spaces)
3. Click **Update Device**
4. Restart the POS application, by closing the browser and opening it again

<div class="error-box">

### Problem: OPOS Control Manager is not found

</div>

The Posiflex OPOS driver was not installed properly.

1. Go back to Step 4 and reinstall
2. Make sure you right-click Setup.exe and select **Run as administrator**
3. Restart the computer after installation

---

## Quick Reference

| What                        | Where to Find It                                                                 |
|-----------------------------|----------------------------------------------------------------------------------|
| OPOS Control Manager        | Start Menu > Search "Posiflex OPOS" or navigate to `C:\Program Files (x86)\Posiflex Inc.\Posiflex OPOS Control\Manager\OPOSAdmin.exe` |
| Device Manager              | Right-click Start button > Device Manager                                        |
| Windows Services            | Press Windows + R > type `services.msc` > Enter                                 |
| Task Manager                | Press Ctrl + Shift + Esc                                                         |
| OPOS Driver Download        | [posiflex.com/document/OPOS-driver](https://www.posiflex.com/document/OPOS-driver/) |

---

## Summary of Steps

<div class="checklist">

1. **Connect** the cash drawer via USB
2. **Download** the Posiflex OPOS driver from the Posiflex website
3. **Extract** the downloaded file using 7-Zip
4. **Install** by running Setup.exe as administrator
5. **Restart** the computer
6. **Configure** using the Posiflex OPOS Control Manager (set logical name to `posist`)
7. **Test** using the CheckHealth button
8. **Done** — the cash drawer is ready to use with the POS application

</div>

<div align="center" style="margin-top:40px; color:#999; font-size:11px;">
  <img src="restroworks-official-logo.png" alt="Restroworks" width="30" style="vertical-align:middle; margin-right:6px;" />
  Restroworks — Internal Documentation
</div>
