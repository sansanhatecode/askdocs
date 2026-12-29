# Incident Response

How we handle production incidents.

## Severity levels

SEV1 means the product is down or customer data is at risk. SEV2 means a major feature is broken for many customers. SEV3 is a minor problem with a workaround.

## Response times

The on-call engineer must acknowledge a SEV1 page within 15 minutes and a SEV2 page within 1 hour. SEV3 issues are handled on the next working day.

## Roles

Every SEV1 and SEV2 incident has an incident commander, who coordinates and makes decisions, and a communications lead, who posts updates. The on-call engineer is the incident commander until someone else takes over explicitly.

## Communication

Open a channel named #inc-YYYYMMDD-short-name. For SEV1, post a status update every 30 minutes, even if nothing has changed. Customer-facing updates go on the status page and are written by the communications lead.

## After the incident

Write a postmortem within 5 working days for every SEV1 and SEV2. Postmortems are blameless: describe what happened and what we will change, not who made a mistake. Action items get an owner and a due date.

## On-call rotation

On-call shifts last one week, from Monday 10:00 to the next Monday 10:00. Engineers on call receive an allowance of 2,000,000 VND per week.
