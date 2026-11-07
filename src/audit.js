class AuditLog {
  constructor(events = [], onChange = () => {}) {
    this.events = events;
    this.onChange = onChange;
  }
  append(paymentId, type, details = {}) {
    const event = { paymentId, type, details, at: new Date().toISOString() };
    this.events.push(event);
    this.onChange(this.events);
    return event;
  }
  forPayment(paymentId) { return this.events.filter((event) => event.paymentId === paymentId); }
}

module.exports = { AuditLog };
