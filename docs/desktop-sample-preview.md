# LightNAS Desktop sample-folder preview

This is a trial for an isolated test NAS. It is off by default, and uploads are
disabled unless separately enabled. Do not
use production data, bind mounts, public reverse proxies, or existing NAS
shares for this trial. It does not install a desktop client or enable sync
automatically.

On the test appliance, provision these three directories next to the NAS
state file (the file configured by `NAS_DATA_FILE`). All three must be real
directories owned by the LightNAS service user, with mode `0700`, on the same
filesystem:

- `desktop-sample-preview/`
- `desktop-sample-preview/sample-share/`
- `desktop-sample-preview/private-grants/`

Place only disposable test files in `sample-share/`. Leave the grant directory
empty before the first run. Never copy grant state into a share.

For the test NAS service only, set `LIGHTNAS_DESKTOP_SAMPLE_PREVIEW=1` and
`LIGHTNAS_DESKTOP_SAMPLE_ORIGIN` to the NAS's direct HTTPS origin, including its
port if it is not 443. The URL must be covered by the NAS certificate. Use the
NAS's working HTTPS certificate and key settings; this preview does not support
an HTTP listener or modify its TLS settings.

Sign in as the NAS owner and navigate to **Settings → Desktop sync preview**.
The displayed share identity goes into LightNAS Desktop. Generate a read-only
pairing request, select it, and copy it. Paste it into NAS Settings and choose
**Fill device details**, or enter the device ID and challenge manually. Confirm
read-only access and paste the
returned approval ID back into Desktop. Choose a fresh local folder and start
sync. The first acceptance check is downloading one test file and verifying its
contents. Sending files to the NAS is disabled by default.

### Optional create-only lab test (Linux)

With the test service stopped, provision one more service-owned directory,
`desktop-sample-preview/private-upload-staging/`, with mode `0700` on the
same filesystem. Set `LIGHTNAS_DESKTOP_SAMPLE_NEW_FILE_UPLOADS=1` for this
test service and start it. In Desktop, request new-file uploads. In NAS
Settings, paste the complete request and separately confirm reading and
adding new files. This grants no ability to replace or delete files.

This flag permits writes to the fixed disposable sample only. Unset it and
restart to restore read-only behavior. To permanently remove an existing
device's credentials, revoke that device. Do not repurpose this lab setting
for an existing share.

To remove one device, refresh **Paired devices** in the same Settings card,
select **Remove access**, and confirm the device ID. Files it already
downloaded are not deleted. A new pairing requires another approval.

Remove the opt-in setting and restart the test service to stop all preview
access. Changing the sample directory or grant-directory identity also makes
current approvals unusable. No data is removed automatically.
