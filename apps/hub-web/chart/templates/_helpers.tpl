{{- define "hub-web.name" -}}
telo-hub-web
{{- end -}}

{{- define "hub-web.selectorLabels" -}}
app.kubernetes.io/name: {{ include "hub-web.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "hub-web.labels" -}}
{{ include "hub-web.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{/* By digest when one is given, else by tag — the chart's appVersion unless overridden. */}}
{{- define "hub-web.image" -}}
{{- if .Values.image.digest -}}
{{ .Values.image.repository }}@{{ .Values.image.digest }}
{{- else -}}
{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}
{{- end -}}
{{- end -}}

{{/* The site's origin: `siteOrigin`, else https:// plus the route's host. validate-values.yaml has refused every case with no answer. */}}
{{- define "hub-web.siteOrigin" -}}
{{- if .Values.siteOrigin -}}
{{ .Values.siteOrigin }}
{{- else if .Values.ingress.enabled -}}
https://{{ .Values.ingress.host }}
{{- else -}}
https://{{ first .Values.httpRoute.hostnames }}
{{- end -}}
{{- end -}}
