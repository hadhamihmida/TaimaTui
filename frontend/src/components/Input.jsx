import React from 'react';

export function Input({
  id,
  name,
  label,
  type = 'text',
  value,
  onChange,
  placeholder,
  error,
  helper,
  required = false,
  disabled = false,
  readOnly = false,
  className = '',
  dir = undefined,
  autoComplete,
  ...props
}) {
  const inputId = id || name;

  return (
    <div className={`form-field ${error ? 'has-error' : ''} ${className}`}>
      {label && (
        <label htmlFor={inputId} className="form-label">
          {label}
          {required && <span className="required-star" aria-hidden="true"> *</span>}
        </label>
      )}
      <input
        id={inputId}
        name={name}
        type={type}
        value={value ?? ''}
        onChange={onChange}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        dir={dir}
        autoComplete={autoComplete}
        aria-invalid={!!error}
        aria-describedby={error ? `${inputId}-error` : helper ? `${inputId}-helper` : undefined}
        className="form-input"
        {...props}
      />
      {error && (
        <p id={`${inputId}-error`} className="form-error" role="alert" aria-live="polite">
          {error}
        </p>
      )}
      {!error && helper && (
        <p id={`${inputId}-helper`} className="form-helper">
          {helper}
        </p>
      )}
    </div>
  );
}

export function Select({
  id,
  name,
  label,
  value,
  onChange,
  options = [],
  error,
  helper,
  required = false,
  disabled = false,
  className = '',
  placeholder = '',
  ...props
}) {
  const selectId = id || name;

  return (
    <div className={`form-field ${error ? 'has-error' : ''} ${className}`}>
      {label && (
        <label htmlFor={selectId} className="form-label">
          {label}
          {required && <span className="required-star" aria-hidden="true"> *</span>}
        </label>
      )}
      <select
        id={selectId}
        name={name}
        value={value ?? ''}
        onChange={onChange}
        disabled={disabled}
        aria-invalid={!!error}
        aria-describedby={error ? `${selectId}-error` : helper ? `${selectId}-helper` : undefined}
        className="form-select"
        {...props}
      >
        {placeholder && <option value="">{placeholder}</option>}
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      {error && (
        <p id={`${selectId}-error`} className="form-error" role="alert" aria-live="polite">
          {error}
        </p>
      )}
      {!error && helper && (
        <p id={`${selectId}-helper`} className="form-helper">
          {helper}
        </p>
      )}
    </div>
  );
}
