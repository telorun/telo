# Changelog

## 0.7.0 - 2026-12-26
### Added
* Breaking: a send through `SmsTwilio.Transport` under a redelivery or re-run is refused unless in `Idempotency.Once`; a plain `retry:` on it repeats only `ERR_SMS_NOT_SENT`.

  - A rate limit or an unreachable service throws `ERR_SMS_NOT_SENT`; a timeout, a lost connection or a 5xx throws `ERR_SMS_UNAVAILABLE`, outcome unknown
  - A redirect from the service is not followed and throws `ERR_SMS_UNAVAILABLE`

## 0.4.0 - 2026-12-13
### Added
* Re-export the sms contract's shapes (Message, SendResult, PhoneNumber) under this module's alias, so an application sending through Twilio imports this module alone. The default sender is typed by the shared PhoneNumber shape.
* The module marks its `sms` import `reexport: true`, so a shape the contract names is re-exported under the module's alias once it declares one.

## 0.3.0 - 2026-12-07
### Fixed
* Requires the next telo release, which its HTTP client dependency now needs: redirects are followed before success is judged and network failures carry declared codes.

## 0.2.1 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.2.0 - 2026-11-04
### Added
* New module. SmsTwilio.Transport sends text messages through the Twilio Messages API (POST <baseUrl>/2010-04-01/Accounts/<accountSid>/Messages.json, a form body of To, From and Body) behind the Sms.Transport contract, as a templated kind with no controller. It is configured with accountSid (AC and 32 hex digits) and authToken, sent as HTTP Basic credentials, a required default from number in E.164 form, and baseUrl (https://api.twilio.com when omitted). The result is Twilio's message SID as messageId, with status sent when Twilio reports sent or delivered and queued for any other accepted status. A 4xx other than 408 and 429 is ERR_SMS_REJECTED; 408, 429, any other non-2xx answer, a 2xx without a SID and an unreachable endpoint are ERR_SMS_UNAVAILABLE, the message carrying Twilio's own error code and explanation. Requires telo 0.128.0 or newer.
